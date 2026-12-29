/**
 * A Python module constant read through its module — `from app import settings`
 * then `settings.FEATURE_X` — or patched by name in a test (`patch("app.settings.FEATURE_X")`,
 * `monkeypatch.setattr(settings, "FEATURE_X", …)`). Without these a constant has
 * no dependents and looks safe to change.
 *
 * Only an UPPER_CASE name of a module this project holds is linked, and only
 * where the receiver is still the imported module.
 */

import type { Edge, Node } from '../types';
import type { ResolutionContext, UnresolvedRef } from './types';
import type { MaybeYield } from './cooperative-yield';
import { stripCommentsForRegex } from './strip-comments';
import { enclosingFn, makeLineAt } from './synth-utils';
import { nodesNamedIn } from './nodes-around';
import { pythonImportsInScope, resolveImportPath } from './import-resolver';

/** What a file must hold for a sync to run the pass again: a use of a constant, or one declared. */
export const PY_MODULE_ATTR_RE = /[\w\]]\.[A-Z][A-Z0-9_]+\b|^[A-Z][A-Z0-9_]+\s*[:=]|\b(?:setattr|patch\.object)\s*\(/m;

const NAME = '[A-Z][A-Z0-9_]+';
/** `patch("a.b.NAME"`, `monkeypatch.setattr("a.b.NAME"`. */
const PATCH_PATH = new RegExp(String.raw`\b(?:patch|setattr|delattr)\s*\(\s*['"]([A-Za-z_][\w.]*)\.(${NAME})['"]`, 'g');
/** `setattr(settings, "NAME"`, `patch.object(settings, "NAME"`. */
const PATCH_OBJECT = new RegExp(String.raw`\b(?:setattr|delattr|patch\.object)\s*\(\s*([A-Za-z_][\w.]*)\s*,\s*['"](${NAME})['"]`, 'g');

const escape = (s: string): string => s.replace(/\./g, '\\.');

/** Whether the text before a match on its line leaves a string open, an f-string's `{…}` aside. */
function insideString(before: string): boolean {
  const open = before.replace(/(['"])(?:\\.|(?!\1)[^\\])*\1/g, '');
  return /['"][^{}]*(?:\{[^{}]*\}[^{}]*)*$/.test(open);
}

export async function pythonModuleAttrEdges(ctx: ResolutionContext, onYield: MaybeYield): Promise<Edge[]> {
  const edges: Edge[] = [];
  const seen = new Set<string>();
  let scanned = 0;

  for (const file of ctx.getAllFiles()) {
    if ((++scanned & 15) === 0) await onYield();
    if (!file.endsWith('.py')) continue;
    const content = ctx.readFile(file);
    if (!content || !PY_MODULE_ATTR_RE.test(content)) continue;
    const safe = stripCommentsForRegex(content, 'python');
    const nodes = ctx.getNodesInFile(file);
    const fileNode = nodes.find((n) => n.kind === 'file');
    const lineOf = makeLineAt(safe, 1);
    const imports = ctx.getImportMappings(file, 'python');

    // The receiver a file writes → the module it was imported as.
    const receivers = new Map<string, string>();
    for (const imp of imports) {
      if (imp.isNamespace) {
        // `import a.b` is read as `a.b.NAME`; `import a.b as c` as `c.NAME`.
        receivers.set(imp.localName === imp.source.split('.').pop() ? imp.source : imp.localName, imp.source);
      } else if (imp.exportedName !== '*') {
        const pkg = resolveImportPath(imp.source, file, 'python', ctx);
        // A package that binds the name itself hands that out, not the submodule.
        if (pkg?.endsWith('__init__.py') && nodesNamedIn(ctx.getNodesInFile(pkg), imp.exportedName).some((n) => n.name === imp.exportedName && n.kind !== 'import')) continue;
        receivers.set(imp.localName, imp.source.endsWith('.') ? imp.source + imp.exportedName : `${imp.source}.${imp.exportedName}`);
      }
    }

    const constants = new Map<string, Node | null>();
    const constant = (module: string, name: string): Node | null => {
      const key = `${module}\0${name}`;
      let found = constants.get(key);
      if (found === undefined) {
        const path = resolveImportPath(module, file, 'python', ctx);
        found = (path && path !== file && path.endsWith('.py')
          ? nodesNamedIn(ctx.getNodesInFile(path), name).find((n) => n.name === name && (n.kind === 'constant' || n.kind === 'variable') && n.qualifiedName === name)
          : null) ?? null;
        constants.set(key, found);
      }
      return found;
    };

    const bound = new Map<string, boolean>();
    /** Whether `receiver` still means the import here: no parameter or local of that name. */
    const stillImported = (receiver: string, name: string, source: Node, line: number): boolean => {
      const head = receiver.split('.')[0]!;
      const key = `${source.id}\0${head}`;
      let ok = bound.get(key);
      if (ok === undefined) {
        const ref = { fromNodeId: source.id, referenceName: `${head}.${name}`, referenceKind: 'references', line, column: 0, filePath: file, language: 'python' } as UnresolvedRef;
        ok = pythonImportsInScope(ref, imports, ctx).some((m) => m.localName === head || (m.isNamespace && m.source.split('.')[0] === head));
        bound.set(key, ok);
      }
      return ok;
    };

    const link = (index: number, module: string, name: string, receiver: string | null): void => {
      const target = constant(module, name);
      if (!target) return;
      const line = lineOf(index);
      const source = enclosingFn(nodes, line) ?? fileNode;
      if (!source || seen.has(`${source.id}>${target.id}`)) return;
      if (receiver && !stillImported(receiver, name, source, line)) return;
      seen.add(`${source.id}>${target.id}`);
      edges.push({
        source: source.id,
        target: target.id,
        kind: 'references',
        line,
        provenance: 'heuristic',
        metadata: { synthesizedBy: 'python-module-attr', event: name, registeredAt: `${file}:${line}` },
      });
    };

    if (receivers.size) {
      const read = new RegExp(String.raw`(?<![\w.])(${[...receivers.keys()].map(escape).join('|')})\.(${NAME})\b`, 'g');
      for (const m of safe.matchAll(read)) {
        if (insideString(safe.slice(safe.lastIndexOf('\n', m.index) + 1, m.index))) continue;
        link(m.index, receivers.get(m[1]!)!, m[2]!, m[1]!);
      }
      for (const m of safe.matchAll(PATCH_OBJECT)) {
        const module = receivers.get(m[1]!);
        if (module) link(m.index, module, m[2]!, m[1]!);
      }
    }
    for (const m of safe.matchAll(PATCH_PATH)) link(m.index, m[1]!, m[2]!, null);
  }
  return edges;
}
