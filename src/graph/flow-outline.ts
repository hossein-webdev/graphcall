/**
 * The story that starts at a route or a WordPress hook, as a short outline:
 * what handles it, what that calls, the hooks it fires and their listeners,
 * the keys it reads and writes, and where the graph stops. No source.
 */
import * as path from 'path';
import type { GraphCall } from '../index';
import type { Edge, Node } from '../types';
import { guardLabel, guardsForFile, siteKey } from './branch-guards';
import { findDynamicBoundaries } from './dynamic-boundary-report';

const MAX_DEPTH = 6;
const MAX_LINES = 40;
const MAX_CHILDREN = 8;
const MAX_CALLERS = 5;
const HTTP_HOPS = new Set(['http-client', 'wp-ajax', 'wp-rest']);

const meta = (edge: Edge): Record<string, unknown> => (edge.metadata ?? {}) as Record<string, unknown>;
const at = (file: string, line: number | undefined): string => (line ? `${file}:${line}` : file);
const isHook = (node: Node): boolean => node.id.startsWith('constant:wp-data:hook:');
const isCallable = (node: Node): boolean => node.kind === 'function' || node.kind === 'method';
const label = (node: Node): string =>
  node.kind === 'method' ? node.qualifiedName.split('::').slice(-2).join('::') : node.kind === 'file' ? `code in ${node.name}` : node.name;

/** The route or hook `query` names, when it names exactly one and nothing else. */
export function flowEntry(cg: GraphCall, query: string): Node | null {
  // `/item/(?P<id>\\d+)`, as WordPress code writes it, is the route `/item/:id`.
  const text = query.trim().replace(/^["'`]|["'`]$/g, '').replace(/\(\?P?<(\w+)>[^)]*\)/g, ':$1');
  const request = /^(?:(GET|POST|PUT|PATCH|DELETE|ANY)\s+)?(\/\S*)$/i.exec(text);
  let found: Node[] = [];
  if (request) {
    const [, method, route] = request;
    found = cg.getNodesByKind('route').filter((n) => {
      const space = n.name.indexOf(' ');
      return n.name.slice(space + 1) === route && (!method || n.name.slice(0, space) === method.toUpperCase());
    });
  } else if (/^[\w/.:\\-]+$/.test(text)) {
    const named = cg.getNodesByName(text);
    // `init` is a hook and may be a function too: the function's source is the likelier ask.
    if (!named.some(isCallable)) found = named.filter(isHook);
  }
  return found.length === 1 ? found[0]! : null;
}

interface Step {
  /** The symbol to walk into; absent for a leaf such as a key read. */
  node?: Node;
  text: string;
  /** The call site, for its condition. */
  site?: { file: string; line: number; column: number | null; callee: string };
}

/** What happens next from `node`, in the order it is written. */
function stepsFrom(cg: GraphCall, node: Node): Step[] {
  if (isHook(node)) {
    return cg
      .getIncomingEdges(node.id)
      .filter((e) => meta(e).access === 'listens to')
      .flatMap((e): Step[] => {
        const listener = cg.getNode(e.source);
        if (!listener) return [];
        const where = isCallable(listener) ? at(listener.filePath, listener.startLine) : String(meta(e).registeredAt ?? listener.filePath);
        return [{ node: isCallable(listener) ? listener : undefined, text: `${isCallable(listener) ? label(listener) : 'closure'}  ${where}` }];
      });
  }
  const route = node.kind === 'route';
  const seen = new Set<string>();
  return cg
    .getOutgoingEdges(node.id)
    .filter((e) => e.kind === 'calls' || e.kind === 'references')
    // A key read carries no column, and is usually the condition of what follows it.
    .sort((a, b) => (a.line ?? 0) - (b.line ?? 0) || (a.column ?? -1) - (b.column ?? -1))
    .flatMap((e): Step[] => {
      const target = cg.getNode(e.target);
      const by = meta(e).synthesizedBy;
      // A `wp-hook` edge repeats what walking the hook itself shows.
      if (!target || by === 'wp-hook' || seen.has(target.id)) return [];
      const line = at(node.filePath, e.line);
      let step: Step | null = null;
      if (isHook(target)) {
        const access = meta(e).access;
        if (access === 'fires' || access === 'schedules') step = { node: target, text: `${access} hook ${target.name}  ${line}` };
      } else if (by === 'wp-data') {
        step = { text: `${String(meta(e).access)} ${String(meta(e).store)} ${target.name}  ${line}` };
      } else if (isCallable(target) && (e.kind === 'calls' || route || by !== undefined)) {
        step = { node: target, text: `${label(target)}  ${at(target.filePath, target.startLine)}` };
      }
      if (!step) return [];
      seen.add(target.id);
      if (step.node && e.line && !route) step.site = { file: node.filePath, line: e.line, column: e.column ?? null, callee: target.name };
      return [step];
    });
}

async function conditionOf(cg: GraphCall, from: Node, step: Step): Promise<string> {
  const site = step.site;
  if (!site) return '';
  const callSite = { line: site.line, column: site.column };
  const guards = (await guardsForFile(path.join(cg.getProjectRoot(), site.file), from.language, [callSite])).get(siteKey(callSite));
  if (!guards?.length) return '';
  // The two nearest conditions; a function's run of early returns repeats on every line.
  return `  only if ${guards.length > 2 ? '… && ' : ''}${guardLabel(guards.slice(-2))}`;
}

export async function buildFlowOutline(cg: GraphCall, entry: Node): Promise<string> {
  const lines: string[] = [`**Flow from \`${entry.name}\`** (${at(entry.filePath, entry.startLine)})`];

  const callers = cg
    .getIncomingEdges(entry.id)
    .filter((e) => (isHook(entry) ? meta(e).access === 'fires' || meta(e).access === 'schedules' : HTTP_HOPS.has(String(meta(e).synthesizedBy))))
    .flatMap((e) => {
      const source = cg.getNode(e.source);
      return source ? [`${label(source)} ${at(source.filePath, e.line)}`] : [];
    });
  if (callers.length) {
    const more = callers.length > MAX_CALLERS ? `, +${callers.length - MAX_CALLERS} more` : '';
    lines.push(`${isHook(entry) ? 'Fired by' : 'Called by'}: ${callers.slice(0, MAX_CALLERS).join(', ')}${more}`);
  }
  lines.push('');

  const shown = new Set<string>([entry.id]);
  const walked: Node[] = [];
  let cut = false;
  let file = '';
  // The file is named when it changes: `:27` is a line of the last one named.
  const placed = (text: string): string => text.replace(/  (\S.*?)(:\d+)$/, (whole, name: string, line: string) => {
    if (name === file) return `  ${line}`;
    file = name;
    return whole;
  });
  const walk = async (node: Node, depth: number): Promise<void> => {
    const steps = stepsFrom(cg, node);
    for (const step of steps.slice(0, MAX_CHILDREN)) {
      if (lines.length >= MAX_LINES) {
        cut = true;
        return;
      }
      const again = step.node && shown.has(step.node.id);
      lines.push(`${'  '.repeat(depth)}- ${placed(step.text)}${await conditionOf(cg, node, step)}${again ? '  (shown above)' : ''}`);
      if (!step.node || again) continue;
      shown.add(step.node.id);
      if (isCallable(step.node)) walked.push(step.node);
      if (depth + 1 < MAX_DEPTH) await walk(step.node, depth + 1);
      else if (stepsFrom(cg, step.node).length) cut = true;
    }
    if (steps.length > MAX_CHILDREN) lines.push(`${'  '.repeat(depth)}- +${steps.length - MAX_CHILDREN} more`);
  };
  await walk(entry, 0);
  if (lines[lines.length - 1] === '') lines.push('- nothing in the index follows from here');

  // A dispatch nobody could resolve is where the outline ends, not the flow.
  const stops = findDynamicBoundaries(cg, walked)
    .flatMap((b) => b.sites.map((s) => `- ${at(b.node.filePath, s.line)}  ${s.snippet}  (${s.label}, decided at run time)`))
    .slice(0, MAX_CALLERS);
  if (stops.length) lines.push('', 'The graph stops here:', ...stops);
  if (cut) lines.push('', 'Cut short. Ask for one of the names above to go further.');
  lines.push('', 'No code shown; ask for any name above to get its source. `:27` is a line of the file named last.');
  return lines.join('\n');
}
