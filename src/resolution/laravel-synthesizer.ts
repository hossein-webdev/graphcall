/**
 * Code Laravel starts, so that no call in the project reaches it:
 *
 *  - `laravel-event`: `event(new X)`, `Event::dispatch(new X)`, `X::dispatch()`
 *    → the `handle` of every listener of X, found by its typed parameter or the
 *    `$listen` map of an EventServiceProvider.
 *  - `laravel-job`: `XJob::dispatch…()`, `dispatch(new XJob)`, the jobs of a
 *    `Bus::chain` / `Bus::batch` and the scheduler's `command(X::class)` /
 *    `job(new X)` → `X::handle`, one edge for each place that sends it.
 *  - `laravel-middleware`: a route → the `handle` of each middleware it names,
 *    by class or by an alias from `bootstrap/app.php` or `app/Http/Kernel.php`;
 *    a global or group middleware is reached from the file that adds it.
 *
 * In a repo with several apps, one app's wiring never reaches another's.
 */

import type { Edge, Node } from '../types';
import type { ResolutionContext } from './types';
import type { MaybeYield } from './cooperative-yield';
import { stripCommentsForRegex } from './strip-comments';
import { enclosingFn, lineAt, linesOf } from './synth-utils';
import { laravelRootOf, laravelRouteMiddleware } from './frameworks/laravel';
import { phpTypeMethod, phpTypeQn } from './name-matcher';
import { argumentsAt } from './call-arguments';
import { TABLE_HINT, appTableId, appTableUses } from './frameworks/laravel-keys';

const PHP_EXT = /\.php$/;
const FANOUT_CAP = 200;

/** `event(new X`, `dispatch(new X`, `Event::dispatch(new X`, `->job(new X`, `Schedule::job(new X`. */
const NEW_DISPATCH = String.raw`(?:\bevent|\bdispatch(?:_sync|Sync|Now)?|(?:->|\bSchedule::)\s*job)\s*\(\s*new\s+(\\?[A-Za-z_][\w\\]*)`;
/** `X::dispatch(`, `X::dispatchSync(`, `X::dispatchIf(` … */
const STATIC_DISPATCH = String.raw`(?<![\w\\])(?!(?:[\w\\]*\\)?(?:Event|Bus)::)(\\?[A-Za-z_][\w\\]*)::dispatch(?:Sync|If|Unless|AfterResponse|Now)?\s*\(`;
/** `$schedule->command(X::class` / `Schedule::command(X::class`. */
const SCHEDULED_COMMAND = String.raw`(?:\$schedule\s*->|\bSchedule::)\s*command\s*\(\s*(\\?[A-Za-z_][\w\\]*)::class`;
/** `Bus::chain(`, `Bus::batch(`, `X::withChain(`: the jobs are in the argument. */
const CHAINED = String.raw`((?:\bBus\s*::\s*(?:chain|batch)|::\s*withChain)\s*\()`;
export const LARAVEL_DISPATCH_RE = new RegExp(`${NEW_DISPATCH}|${STATIC_DISPATCH}|${SCHEDULED_COMMAND}|${CHAINED}`, 'g');
const NEW_CLASS = /\bnew\s+(\\?[A-Za-z_][\w\\]*)/g;

// A `$listen` entry: `Event::class => [Listener::class, …]`, key/values as `::class` or strings.
const LISTEN_ENTRY_RE = /(?:([A-Za-z_\\][\w\\]*)::class|'([^']+)'|"([^"]+)")\s*=>\s*\[([^\]]*)\]/g;
const LISTEN_CLASS_RE = /(?:([A-Za-z_\\][\w\\]*)::class|'([^']+)'|"([^"]+)")/g;
/** An alias entry, `'role' => EnsureRole::class` or `=> 'App\Http\Middleware\EnsureRole'`. */
const ALIAS_ENTRY_RE = /(['"])([^'"]+)\1\s*=>\s*(?:(\\?[A-Za-z_][\w\\]*)::class|(['"])([^'"]+)\4)/g;
/** Where an app declares its middleware aliases, and what opens the list there. */
const ALIAS_FILES: Array<[RegExp, RegExp]> = [
  [/(?:^|\/)bootstrap\/app\.php$/, /->\s*alias\s*\(\s*\[/g],
  [/(?:^|\/)app\/Http\/Kernel\.php$/, /\$(?:middlewareAliases|routeMiddleware)\s*=\s*\[/g],
];

/** Middleware added for every request or a whole group: Laravel 11's builder calls, and the Kernel's lists. */
const GLOBAL_CALL = /\$middleware\s*->\s*(append|prepend|appendToGroup|prependToGroup|web|api)\s*\(/g;
const KERNEL_LIST = /\$middleware(?:Groups)?\s*=\s*\[/g;
const CLASS_CONST = /(\\?[A-Za-z_][\w\\]*)::class/g;

/** A class that runs without its route naming it: for `global`, or for the routes of a group such as `api`; `first` before Laravel's own. */
interface GlobalMiddleware { written: string; index: number; group: string; first: boolean }

/** Where each class added as global or group middleware is named in `safe`. */
function globalMiddleware(file: string, safe: string): GlobalMiddleware[] {
  const spans: Array<[number, string, group: string, first: boolean]> = [];
  if (/(?:^|\/)bootstrap\/app\.php$/.test(file)) {
    for (const call of safe.matchAll(GLOBAL_CALL)) {
      const open = call.index + call[0].length - 1;
      const args = argumentsAt(safe, open);
      if (!args) continue;
      const text = safe.slice(open, open + args.join(',').length + 80);
      if (call[1] === 'web' || call[1] === 'api') {
        // `remove:` and `replace:` take classes away; only what is added runs.
        for (const added of text.matchAll(/\b(?:append|prepend)\s*:\s*/g)) {
          const at = added.index + added[0].length;
          const value = text[at] === '[' ? arrayBody(text, at) ?? '' : /^[\w\\]+::class/.exec(text.slice(at))?.[0] ?? '';
          spans.push([open + at + (text[at] === '[' ? 1 : 0), value, call[1], added[0].startsWith('prepend')]);
        }
      } else {
        const last = args[args.length - 1] ?? '';
        const at = safe.indexOf(last, open);
        const group = call[1]!.endsWith('ToGroup') ? /^['"](\w+)['"]$/.exec(args[0] ?? '')?.[1] ?? '' : 'global';
        if (at >= 0) spans.push([at, last, group, call[1]!.startsWith('prepend')]);
      }
    }
  } else if (/(?:^|\/)app\/Http\/Kernel\.php$/.test(file)) {
    for (const list of safe.matchAll(KERNEL_LIST)) {
      const from = list.index + list[0].length - 1;
      const body = arrayBody(safe, from) ?? '';
      const groups = [...body.matchAll(/['"](\w+)['"]\s*=>\s*\[/g)];
      if (groups.length === 0) spans.push([from + 1, body, 'global', false]);
      for (const g of groups) {
        const start = g.index + g[0].length;
        const list = arrayBody(body, start - 1) ?? '';
        // What stands before Laravel's own binding of models runs before `auth` too.
        const own = list.search(/\bSubstituteBindings::class/);
        const split = own < 0 ? 0 : own;
        spans.push([from + 1 + start, list.slice(0, split), g[1]!, true], [from + 1 + start + split, list.slice(split), g[1]!, false]);
      }
    }
  }
  return spans.flatMap(([at, text, group, first]) => [...text.matchAll(CLASS_CONST)].map((m) => ({ written: m[1]!, index: at + m.index, group, first })));
}

/** The `new X` a chain is given: written in its array, or put into the variable it names by this function. */
function chainedJobs(safe: string, open: number, from: number): Array<{ written: string; index: number }> {
  const first = argumentsAt(safe, open)?.[0] ?? '';
  const spans: Array<[number, string]> = [];
  const variable = /^\$(\w+)$/.exec(first)?.[1];
  if (variable) {
    const body = safe.slice(from, open);
    const filled = new RegExp(String.raw`(?:\$${variable}\s*(?:\[\s*\])?\s*=(?!=)|\barray_push\s*\(\s*\$${variable}\s*,)[^;]*`, 'g');
    for (const m of body.matchAll(filled)) spans.push([from + m.index, m[0]]);
  } else spans.push([safe.indexOf(first, open), first]);
  return spans.flatMap(([at, text]) => [...text.matchAll(NEW_CLASS)].map((m) => ({ written: m[1]!, index: at + m.index })));
}

/** Short class name from a PHP reference: `\App\Events\Foo` → `Foo`. */
function simpleName(s: string): string {
  return s.replace(/^\\/, '').split('\\').pop()!.split('::').pop()!.trim();
}

/** The first-parameter class type(s) of a `handle(...)` declaration — union-split, short-named,
 *  primitives dropped. `handle(A|B $e)` → [A, B]; `handle(string $x)` / `handle()` → []. */
function handleEventTypes(decl: string): string[] {
  const m = /function\s+handle\s*\(\s*(?:\.\.\.\s*)?(\??[A-Za-z_\\][\w\\|]*)\s+&?\s*(?:\.\.\.\s*)?\$/.exec(decl);
  if (!m) return [];
  return m[1]!
    .replace(/^\?/, '')
    .split('|')
    .map((t) => simpleName(t))
    .filter((t) => /^[A-Z]\w*$/.test(t));
}

/** From an opening `[`, the bracket-balanced body up to its matching `]`. */
function arrayBody(src: string, openIdx: number): string | null {
  let depth = 0;
  for (let i = openIdx; i < src.length; i++) {
    if (src[i] === '[') depth++;
    else if (src[i] === ']' && --depth === 0) return src.slice(openIdx + 1, i);
  }
  return null;
}

/** The `handle` method of the class written `written` in `file`, its own or inherited. */
function handleOfClass(written: string, file: string, ctx: ResolutionContext): Node | null {
  return phpTypeMethod(phpTypeQn(written, file, ctx), 'handle', ctx, file)?.method ?? null;
}

export async function laravelEdges(ctx: ResolutionContext, onYield: MaybeYield): Promise<Edge[]> {
  let scanned = 0;
  const appOf = (file: string): string | null => laravelRootOf(file, ctx);
  /** Whether wiring in `a` can reach code in `b`: the same app, or either in no app. */
  const reaches = (a: string, b: string): boolean => {
    const x = appOf(a);
    const y = appOf(b);
    return x === null || y === null || x === y;
  };
  // event short name → its listener `handle` methods (deduped by node id).
  const listeners = new Map<string, Map<string, Node>>();
  const listen = (event: string, handle: Node): void => {
    let m = listeners.get(event);
    if (!m) listeners.set(event, (m = new Map()));
    m.set(handle.id, handle);
  };
  const ownHandle = (cls: Node): Node | undefined =>
    ctx.getNodesInFile(cls.filePath).find(
      (n) => n.kind === 'method' && n.name === 'handle' && n.startLine >= cls.startLine && n.startLine <= (cls.endLine ?? cls.startLine),
    );
  // alias → where it is declared and the class it names, per app.
  const aliases = new Map<string, { written: string; file: string; line: number }>();
  const global: Array<Omit<GlobalMiddleware, 'index'> & { file: string; line: number }> = [];

  for (const file of ctx.getAllFiles()) {
    if ((++scanned & 15) === 0) await onYield();
    if (!PHP_EXT.test(file)) continue;
    const content = ctx.readFile(file);
    if (!content) continue;

    // (A) typed listener handles — node-driven, so a commented-out method can't leak in.
    if (content.includes('function handle')) {
      const lines = linesOf(content);
      for (const node of ctx.getNodesInFile(file)) {
        if (node.kind !== 'method' || node.name !== 'handle') continue;
        const decl = lines.slice(node.startLine - 1, node.startLine + 2).join('\n');
        for (const ev of handleEventTypes(decl)) listen(ev, node);
      }
    }

    // (B) the EventServiceProvider `$listen` map — parsed from comment-stripped source so a
    // fully-commented map (firefly's, on auto-discovery) contributes nothing.
    if (content.includes('$listen')) {
      const safe = stripCommentsForRegex(content, 'php');
      const decl = safe.search(/\$listen\s*=\s*\[/);
      const body = decl >= 0 ? arrayBody(safe, safe.indexOf('[', decl)) : null;
      for (const entry of body?.matchAll(LISTEN_ENTRY_RE) ?? []) {
        const event = simpleName(entry[1] ?? entry[2] ?? entry[3] ?? '');
        for (const named of entry[4]!.matchAll(LISTEN_CLASS_RE)) {
          const name = simpleName(named[1] ?? named[2] ?? named[3] ?? '');
          const cls = ctx.getNodesByName(name).find((n) => n.kind === 'class' && reaches(file, n.filePath) && ownHandle(n));
          if (cls) listen(event, ownHandle(cls)!);
        }
      }
    }

    if (content.includes('middleware') && /(?:^|\/)(?:bootstrap\/app|app\/Http\/Kernel)\.php$/.test(file)) {
      const safe = stripCommentsForRegex(content, 'php');
      for (const { index, ...added } of globalMiddleware(file, safe)) global.push({ ...added, file, line: lineAt(safe, index) });
    }

    for (const [isAliasFile, opening] of ALIAS_FILES) {
      if (!isAliasFile.test(file)) continue;
      const safe = stripCommentsForRegex(content, 'php');
      for (const open of safe.matchAll(opening)) {
        const from = open.index! + open[0].length - 1;
        const body = arrayBody(safe, from) ?? '';
        for (const entry of body.matchAll(ALIAS_ENTRY_RE)) {
          const written = entry[3] ?? `\\${entry[5]!.replace(/^\\+/, '')}`;
          aliases.set(`${appOf(file) ?? ''}\0${entry[2]!}`, { written, file, line: lineAt(safe, from + 1 + entry.index!) });
        }
      }
    }
  }

  const edges: Edge[] = [];
  const seen = new Set<string>();
  const link = (source: Node, target: Node, line: number, synthesizedBy: string, via: string, registeredAt: string, more: Record<string, unknown> = {}): boolean => {
    // Each place a job is sent from is its own call site.
    const key = `${source.id}>${target.id}${synthesizedBy === 'laravel-job' ? `@${line}` : ''}`;
    if (source.id === target.id || seen.has(key)) return false;
    seen.add(key);
    edges.push({ source: source.id, target: target.id, kind: 'calls', line, provenance: 'heuristic', metadata: { synthesizedBy, via, registeredAt, ...more } });
    return true;
  };

  for (const [order, { written, file, line, group, first }] of global.entries()) {
    const source = ctx.getNodesInFile(file).find((n) => n.kind === 'file');
    const handle = handleOfClass(written, file, ctx);
    if (source && handle) link(source, handle, line, 'laravel-middleware', simpleName(written), `${file}:${line}`, { group, first, order });
  }

  // Each dispatch site → the job's own `handle`, else every listener of the event.
  for (const file of ctx.getAllFiles()) {
    if ((++scanned & 15) === 0) await onYield();
    if (!PHP_EXT.test(file)) continue;
    const content = ctx.readFile(file);
    if (!content) continue;
    LARAVEL_DISPATCH_RE.lastIndex = 0;
    const dispatches = LARAVEL_DISPATCH_RE.test(content);
    // matchAll starts where a global pattern's last search ended.
    LARAVEL_DISPATCH_RE.lastIndex = 0;
    if (!dispatches) continue;
    const safe = stripCommentsForRegex(content, 'php');
    const nodesInFile = ctx.getNodesInFile(file);
    const fileNode = nodesInFile.find((n) => n.kind === 'file');
    let added = 0;
    let lineStarts: number[] | null = null;
    for (const m of safe.matchAll(LARAVEL_DISPATCH_RE)) {
      if (added >= FANOUT_CAP) break;
      if (m[4]) {
        const sent = lineAt(safe, m.index!);
        const fn = enclosingFn(nodesInFile, sent);
        const source = fn ?? fileNode;
        if (!source) continue;
        const open = m.index! + m[0].length - 1;
        lineStarts ??= [0, ...[...safe.matchAll(/\n/g)].map((n) => n.index! + 1)];
        // shortcut: a job put into the list further back than this is not seen.
        const start = Math.max(open - 20_000, fn ? lineStarts[fn.startLine - 1] ?? 0 : 0);
        for (const { written, index } of chainedJobs(safe, open, start)) {
          const job = handleOfClass(written, file, ctx);
          const line = lineAt(safe, index);
          if (job && link(source, job, line, 'laravel-job', simpleName(written), `${file}:${sent}`)) added++;
        }
        continue;
      }
      const written = (m[1] ?? m[2] ?? m[3])!;
      const line = lineAt(safe, m.index!);
      // Top-level code (routes/console.php, a closure) is the file's own.
      const from = enclosingFn(nodesInFile, line) ?? fileNode;
      if (!from || /^parent$/i.test(written)) continue;
      const self = /^(?:self|static)$/i.test(written)
        ? nodesInFile.find((n) => n.kind === 'class' && n.startLine <= line && (n.endLine ?? n.startLine) >= line)
        : undefined;
      const job = self ? ownHandle(self) : handleOfClass(written, file, ctx);
      const via = simpleName(self?.name ?? written);
      const site = `${file}:${line}`;
      if (job) {
        if (link(from, job, line, 'laravel-job', via, site)) added++;
        continue;
      }
      for (const target of listeners.get(via)?.values() ?? []) {
        if (reaches(file, target.filePath) && link(from, target, line, 'laravel-event', via, site)) added++;
      }
    }
  }

  // Each route → the middleware it names.
  const routesByFile = new Map<string, Node[]>();
  for (const route of ctx.getNodesByKind('route')) {
    if (route.language !== 'php') continue;
    const list = routesByFile.get(route.filePath);
    if (list) list.push(route);
    else routesByFile.set(route.filePath, [route]);
  }
  for (const [file, routes] of routesByFile) {
    await onYield();
    const content = ctx.readFile(file);
    if (!content || !content.includes('middleware')) continue;
    const safe = stripCommentsForRegex(content, 'php');
    const byLine = laravelRouteMiddleware(safe);
    const app = appOf(file) ?? '';
    for (const route of routes) {
      for (const [order, name] of (byLine.get(route.startLine) ?? []).entries()) {
        // `role:admin` is the alias `role` with a parameter.
        const [bare] = name.endsWith('::class') ? [name] : name.split(':');
        const alias = aliases.get(`${app}\0${bare}`);
        const handle = alias
          ? handleOfClass(alias.written, alias.file, ctx)
          : name.endsWith('::class') ? handleOfClass(name.slice(0, -'::class'.length), file, ctx)
          : null;
        if (handle) {
          link(route, handle, route.startLine, 'laravel-middleware', bare!, alias ? `${alias.file}:${alias.line}` : `${file}:${route.startLine}`, { order });
        }
      }
    }
  }

  // Each table a migration creates → what creates, changes and queries it, and its model.
  for (const file of ctx.getAllFiles()) {
    if ((++scanned & 15) === 0) await onYield();
    const content = PHP_EXT.test(file) ? ctx.readFile(file) : null;
    if (!content || !TABLE_HINT.test(content)) continue;
    const safe = stripCommentsForRegex(content, 'php');
    const nodes = ctx.getNodesInFile(file);
    for (const { index, table, access } of appTableUses(safe)) {
      const target = ctx.getNodesByName(table).find((n) => n.id === appTableId(table));
      if (!target) continue;
      const line = lineAt(safe, index);
      const source = access === 'is the model of' ? nodes.find((n) => n.kind === 'class' && n.startLine === line) : enclosingFn(nodes, line) ?? nodes.find((n) => n.kind === 'file');
      if (!source || seen.has(`${source.id}>${target.id}`)) continue;
      seen.add(`${source.id}>${target.id}`);
      edges.push({ source: source.id, target: target.id, kind: 'references', line, provenance: 'heuristic',
        metadata: { synthesizedBy: 'wp-data', event: table, store: 'database table', access } });
    }
  }
  return edges;
}
