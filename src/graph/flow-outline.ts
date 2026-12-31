/**
 * The story that starts at a route or a WordPress hook, as a short outline:
 * who may call it, what handles it, what that calls, the hooks it fires and
 * their listeners, the keys and tables it reads and writes, and where the graph
 * stops. No source.
 *
 * The steps of the handler, or the listeners of the hook, are all listed; what
 * happens inside them is listed level by level while there is room.
 */
import * as fs from 'fs';
import * as path from 'path';
import type { GraphCall } from '../index';
import type { Edge, Node } from '../types';
import { callSpansForFile, guardLabel, guardsForFile, siteKey, type CallSite, type CallSpan } from './branch-guards';
import { classifyEffect } from '../ui-server/api/effects';
import { argumentsAt } from '../resolution/call-arguments';
import { findDynamicBoundaries } from './dynamic-boundary-report';

const MAX_DEPTH = 6;
export const MAX_FLOW_LINES = 60;
/** Steps listed inside a step below the first ones; one with more says how many. */
const MAX_INSIDE = 12;
/** The same for the functions the handler or the listeners call; one with more is cut there. */
const MAX_INSIDE_MAIN = 25;
/** Different conditions printed for a step called several times. */
const MAX_CONDITIONS = 3;
const MAX_CALLERS = 5;
/** A condition longer than this is cut to the nearest two of its parts. */
const MAX_CONDITION = 160;
/** A condition this long is not printed again on the next line. */
const LONG_CONDITION = 24;
const HTTP_HOPS = new Set(['http-client', 'wp-ajax', 'wp-rest']);

const meta = (edge: Edge): Record<string, unknown> => (edge.metadata ?? {}) as Record<string, unknown>;
const at = (file: string, line: number | undefined): string => (line ? `${file}:${line}` : file);
const isHook = (node: Node): boolean => node.id.startsWith('constant:wp-data:hook:');
const isCallable = (node: Node): boolean => node.kind === 'function' || node.kind === 'method';
const label = (node: Node): string =>
  node.name.startsWith('{closure:') ? 'closure' :
  node.kind === 'method' ? node.qualifiedName.split('::').slice(-2).join('::') : node.kind === 'file' ? `code in ${node.name}` : node.name;

/**
 * A route's parameters written one way: `/item/(?P<id>\\d+)` (WordPress),
 * `/item/[id]`, `/item/[...id]`, `/item/{id}` and `/item/<int:id>` are `/item/:id`.
 */
const plainRoute = (route: string): string =>
  route
    .replace(/\(\?P?<(\w+)>[^)]*\)/g, ':$1')
    .replace(/\[\[?(?:\.\.\.)?([\w-]+)\]?\]|\{(?:\.\.\.)?([\w-]+)[^}/]*\}|<(?:\w+:)?([\w-]+)>|:([\w-]+)[*+?]?/g, (_, a, b, c, d) => `:${a ?? b ?? c ?? d}`);

/** Whether a route's segments accept the segments asked for: a parameter takes any one. */
const accepts = (route: readonly string[], asked: readonly string[]): boolean =>
  route.length === asked.length && route.every((segment, i) => segment === asked[i] || segment.startsWith(':'));
const segmentsOf = (path: string): string[] => plainRoute(path).split('/').filter(Boolean);
const methodAndPath = (route: Node): [string, string] => {
  const space = route.name.indexOf(' ');
  return [route.name.slice(0, space), route.name.slice(space + 1)];
};

/**
 * The routes a request reaches: by its path as registered, else by one a
 * parameter of the route takes, else by the end of the path, which is what a
 * plugin's author calls a route by (`/admin/limits` for
 * `/wp-json/shop/v1/admin/:what`). Empty when there is none.
 */
function routesFor(cg: GraphCall, method: string | undefined, route: string): Node[] {
  const asked = segmentsOf(route);
  const routes = cg.getNodesByKind('route')
    .map((node) => ({ node, verb: methodAndPath(node)[0], segments: segmentsOf(methodAndPath(node)[1]) }))
    .filter(({ verb }) => !method || verb === method.toUpperCase() || verb === 'ANY' || verb === 'ALL');
  const literal = (segments: readonly string[]): boolean => segments.some((segment) => !segment.startsWith(':'));
  for (const reached of [
    (s: string[]) => s.join('/') === asked.join('/'),
    (s: string[]) => literal(s) && accepts(s, asked),
    // The namespace of the route (`{$ns}`, one segment here) or the start of the request is the part left out.
    (s: string[]) => asked.length > 0 && s.length > asked.length && literal(s.slice(-asked.length)) && accepts(s.slice(-asked.length), asked),
    (s: string[]) => s[0] === 'wp-json' && s[1]?.startsWith(':') === true && s.length > 2 && asked[0] === 'wp-json'
      && asked.length >= s.length && literal(s.slice(2)) && accepts(s.slice(2), asked.slice(2 - s.length)),
  ]) {
    const found = routes.filter(({ segments }) => reached(segments));
    if (found.length > 0) return found.map(({ node }) => node);
  }
  return [];
}

/**
 * Said of a request (`POST /orders/undo`) no one route answers: the routes that
 * could be meant, or the nearest ones. Null when the index has no routes.
 */
export function routeNotFound(cg: GraphCall, request: string): string | null {
  const [, method, route] = /^(\w+)\s+(\/\S*)$/.exec(request.trim()) ?? [];
  const all = cg.getNodesByKind('route');
  if (!route || all.length === 0) return null;
  const line = (node: Node): string => `- \`${node.name}\`  ${at(node.filePath, node.startLine)}`;
  const reached = routesFor(cg, method, route);
  if (reached.length > 1) {
    return [`${reached.length} routes answer to \`${request}\`. Ask for one as it is written here:`, '', ...reached.slice(0, 15).map(line), ...(reached.length > 15 ? [`- +${reached.length - 15} more`] : [])].join('\n');
  }
  const asked = new Set(segmentsOf(route).filter((segment) => segment !== 'wp-json' && segment !== 'api' && !/^v\d+$/.test(segment)));
  const near = all
    .map((node) => ({ node, shared: segmentsOf(methodAndPath(node)[1]).filter((segment) => asked.has(segment)).length }))
    .filter(({ shared }) => shared > 0)
    .sort((a, b) => b.shared - a.shared)
    .slice(0, 6);
  return [
    `No route \`${request}\` is in the index, which has ${all.length} ${all.length === 1 ? 'route' : 'routes'}. A route whose path is put together at run time, or registered by a helper of the project, may be missing: search for the end of its path.`,
    ...(near.length > 0 ? ['', 'Nearest by path:', ...near.map(({ node }) => line(node))] : []),
  ].join('\n');
}

/**
 * The route or hook `query` names, when it names exactly one and nothing else.
 * `about` says the query asks what happens there: a hook is then meant even
 * where a function has its name.
 */
export function flowEntry(cg: GraphCall, query: string, about = false): Node | null {
  const text = plainRoute(query.trim().replace(/^["'`]|["'`]$/g, ''));
  const request = /^(?:(GET|POST|PUT|PATCH|DELETE|ANY)\s+)?(\/\S*)$/i.exec(text);
  let found: Node[] = [];
  if (request) {
    const [, method, route] = request;
    // A path alone may be a file's, so it has to be a route's as written.
    found = method ? routesFor(cg, method, route!) : cg.getNodesByKind('route').filter((n) => plainRoute(methodAndPath(n)[1]) === route);
  } else if (/^[\w/.:\\-]+$/.test(text)) {
    const named = cg.getNodesByName(text);
    // `init` is a hook and may be a function too: the function's source is the likelier ask.
    if (about || !named.some(isCallable)) found = named.filter(isHook);
  }
  return found.length === 1 ? found[0]! : null;
}

interface Step {
  /** The symbol to walk into; absent for a leaf such as a key read. */
  node?: Node;
  text: string;
  /** The conditions it runs under, whole; '' when none or when its calls differ. */
  when: string;
  /** The nearest two of them, as printed. */
  shown: string;
}

/** One place a step happens, before it is put in order. */
interface Site {
  /** What happens, so a second call of one helper is not a second step. */
  key: string;
  node?: Node;
  text: string;
  line: number;
  column: number | null;
  /** The name called there: a site whose call has another name is not placed. */
  callee: string;
  /** Reads the text from the call as written; null drops the site. */
  read?: (call: string) => string | null;
}

/** Objects whose calls reach a database, when nothing in the index says which table. */
const DATABASE = /^(?:await\s+)?(?:this\.)?(?:\w*[pP]risma\w*|db|knex|sequelize|pool|pgClient|entityManager|\w+(?:Repository|Repo))\b/;

/** Functions of a library or of WordPress that reach another server or send mail. */
const REQUEST = /^\\?(?:wp_(?:safe_)?remote_(?:get|post|head|request)|curl_exec|fetch|axios(?:\.\w+)?|got(?:\.\w+)?|ky(?:\.\w+)?|requests\.\w+|Http(?:::|\.)(?:get|post|put|patch|delete|send)|https?\.(?:get|request))$/;
const MAIL = /^\\?(?:wp_mail|mail|Mail(?:::|\.)\w+)$/;

/** `sends a request: wp_remote_post($url)` for the call as written. */
function requestSent(call: string): string {
  const open = call.indexOf('(');
  const to = (argumentsAt(call, open)?.[0] ?? '').replace(/\s+/g, ' ');
  return `${call.slice(0, Math.max(0, open)).trim()}(${to.length > 70 ? `${to.slice(0, 70)}…` : to})`;
}

/** `writes table User` for `prisma.user.create({…})`; null when the call neither reads nor writes. */
function databaseUse(call: string, table: string | null): string | null {
  const written = call.replace(/\([\s\S]*$/, '').replace(/\s+/g, '');
  const effect = classifyEffect({ text: written, kind: 'calls', language: 'typescript' });
  if (effect?.category !== 'database' || !effect.access || /\$(?:transaction|connect|disconnect)$/.test(written)) return null;
  const name = table ?? effect.model;
  return `${effect.access}s ${name ? `table ${name}` : `the database (${written})`}`;
}

/**
 * The middleware a Laravel route runs through, in order: what every request
 * passes, what its group (`routes/api.php` is `api`) adds, and what the route
 * names, `auth` ahead of the rest of it as Laravel sorts it.
 */
function middlewareOf(cg: GraphCall, route: Node): Edge[] {
  if (route.kind !== 'route' || route.language !== 'php') return [];
  const order = (e: Edge): number => Number(meta(e).order ?? 0);
  const isMiddleware = (e: Edge): boolean => meta(e).synthesizedBy === 'laravel-middleware';
  const named = cg.getOutgoingEdges(route.id).filter(isMiddleware).sort((a, b) => order(a) - order(b));
  const folder = /^(.*?)(?:^|\/)routes\/(?:(\w+)(?=[/.]))?/.exec(route.filePath);
  if (!folder) return named;
  const root = folder[1] ? `${folder[1]}/` : '';
  const added = ['bootstrap/app.php', 'app/Http/Kernel.php'].flatMap((file) =>
    cg.getNodesInFile(root + file).filter((n) => n.kind === 'file').flatMap((n) => cg.getOutgoingEdges(n.id)).filter(isMiddleware));
  const of = (group: string | undefined, first: boolean): Edge[] =>
    added.filter((e) => meta(e).group === group && meta(e).first === first).sort((a, b) => order(a) - order(b));
  const auth = folder[2] === 'api' || folder[2] === 'web' ? named.filter((e) => meta(e).via === 'auth' || meta(e).via === 'Authenticate') : [];
  const once = new Set<string>();
  return [
    ...of('global', true), ...of('global', false), ...of(folder[2], true), ...auth, ...of(folder[2], false), ...named.filter((e) => !auth.includes(e)),
  ].filter((e) => !once.has(e.target) && once.add(e.target)).map((e) => ({ ...e, line: route.startLine, column: undefined }));
}

function sitesOf(cg: GraphCall, node: Node, lines: readonly string[]): Site[] {
  const route = node.kind === 'route';
  /** A key's edge has a line and no column: the name on that line is where it is used. */
  const placed = (line: number, name: string): Pick<Site, 'line' | 'column'> => {
    const text = lines[line - 1] ?? '';
    const named = text.indexOf(name);
    const column = named < 0 ? text.indexOf('wpdb->') : named;
    return { line, column: column < 0 ? null : column };
  };
  const sites = [...middlewareOf(cg, node), ...cg.getOutgoingEdges(node.id).filter((e) => !route || meta(e).synthesizedBy !== 'laravel-middleware')]
    .filter((e) => e.kind === 'calls' || e.kind === 'references' || e.kind === 'instantiates')
    .flatMap((e): Site[] => {
      const target = cg.getNode(e.target);
      const by = meta(e).synthesizedBy;
      // A `wp-hook` edge repeats what walking the hook itself shows.
      if (!target || by === 'wp-hook') return [];
      const line = e.line ?? node.startLine;
      if (isHook(target)) {
        const access = meta(e).access;
        if (access !== 'fires' && access !== 'schedules') return [];
        return [{ key: target.id, node: target, text: `${access} hook ${target.name}  ${at(node.filePath, line)}`, ...placed(line, target.name), callee: '' }];
      }
      if (by === 'wp-data') {
        const uses = (meta(e).uses as Array<[number, string]> | undefined) ?? [[line, String(meta(e).access)]];
        return uses.map(([used, access]) => ({
          key: `${access} ${target.id}`,
          text: `${access} ${String(meta(e).store)} ${target.name}  ${at(node.filePath, used)}`,
          ...placed(used, target.name),
          callee: '',
        }));
      }
      const place = { line, column: e.column ?? null };
      const refName = String(meta(e).refName ?? '');
      if (target.language === 'prisma' || target.language === 'sql') {
        return [{ key: `${refName} ${target.id}`, text: `  ${at(node.filePath, line)}`, ...place, callee: refName.split('.').pop()!, read: (call) => databaseUse(call, target.name) }];
      }
      if (!isCallable(target) || e.kind === 'instantiates' || (e.kind !== 'calls' && !route && by === undefined)) return [];
      return [{ key: target.id, node: target, text: `${label(target)}  ${at(target.filePath, target.startLine)}`, ...place, callee: refName.split(/[.:>]/).pop() || target.name }];
    });
  // A library call has no node to point at; one to a database is a step all the same.
  for (const ref of cg.getUnresolvedReferencesFrom(node.id)) {
    if (ref.referenceKind !== 'calls') continue;
    const mail = MAIL.test(ref.referenceName);
    if (mail || REQUEST.test(ref.referenceName)) {
      sites.push({
        key: `${ref.referenceName} ${ref.line}`, text: `  ${at(node.filePath, ref.line)}`, line: ref.line, column: ref.column,
        callee: ref.referenceName.split(/[.:\\]/).pop()!, read: (call) => `${mail ? 'sends mail' : 'sends a request'}: ${requestSent(call || `${ref.referenceName}(`)}`,
      });
      continue;
    }
    if (!DATABASE.test(ref.referenceName)) continue;
    sites.push({
      key: ref.referenceName, text: `  ${at(node.filePath, ref.line)}`, line: ref.line, column: ref.column,
      callee: ref.referenceName.split('.').pop()!, read: (call) => databaseUse(call, null),
    });
  }
  return sites;
}

/**
 * Sites in the order they run: as written, except that a call made as an
 * argument runs before the call it is passed to. One inside a callback does not.
 */
function inOrder<T extends { line: number; column: number | null; span?: CallSpan }>(sites: T[]): T[] {
  const sorted = [...sites].sort((a, b) => a.line - b.line || (a.column ?? -1) - (b.column ?? -1) || (b.span?.end ?? 0) - (a.span?.end ?? 0));
  const out: T[] = [];
  const emit = (from: number, end: number): number => {
    let i = from;
    while (i < sorted.length) {
      const site = sorted[i]!;
      if (site.span ? site.span.start >= end : end !== Infinity) break;
      if (!site.span) { out.push(site); i++; continue; }
      const mark = out.length;
      i = emit(i + 1, site.span.end);
      const inside = out.splice(mark);
      const first = inside.filter((s) => s.span?.scope === site.span!.scope);
      out.push(...first, site, ...inside.filter((s) => !first.includes(s)));
    }
    return i;
  };
  emit(0, Infinity);
  return out;
}

const readLines = (cg: GraphCall, file: string): string[] => {
  try {
    return fs.readFileSync(path.join(cg.getProjectRoot(), file), 'utf8').split(/\r?\n/);
  } catch {
    return [];
  }
};

/** Who may call a WordPress REST route, as its registration says. */
async function accessCheck(route: Node, lines: readonly string[]): Promise<{ text: string; written: string } | null> {
  if (route.language !== 'php' || !route.name.includes(' /wp-json/')) return null;
  const { restRoutes } = await import('../resolution/frameworks/wordpress');
  const { stripCommentsForRegex } = await import('../resolution/strip-comments');
  const found = restRoutes(stripCommentsForRegex(lines.join('\n'), 'php')).find((r) => r.line === route.startLine && `${route.filePath}::${r.method}:${r.path}` === route.qualifiedName);
  if (!found) return null;
  const written = found.permission;
  if (!written) return { text: `access check: none written  ${at(route.filePath, route.startLine)}`, written: '' };
  const first = written.split('\n')[0]!.trim();
  const key = lines.findIndex((l, i) => i >= route.startLine - 1 && l.includes('permission_callback') && l.includes(first));
  const where = at(route.filePath, key < 0 ? route.startLine : key + 1);
  if (/^['"]__return_true['"]$/.test(written)) return { text: `access check: none, open to everyone (__return_true)  ${where}`, written };
  const inline = /^(?:static\s+)?(?:function|fn)\b/.test(written);
  const answer = inline ? /(?:\breturn\s+|=>\s*)([^;{}]+?)\s*;?\s*\}?$/.exec(written)?.[1]?.replace(/\s+/g, ' ') : written.replace(/\s+/g, ' ');
  return { text: `access check: ${answer && answer.length <= 120 ? answer : 'written inline'}  ${where}`, written };
}

/** What happens next from `node`, in the order it runs. */
async function stepsFrom(cg: GraphCall, node: Node): Promise<Step[]> {
  if (isHook(node)) {
    return cg
      .getIncomingEdges(node.id)
      .filter((e) => meta(e).access === 'listens to')
      .flatMap((e) => {
        const listener = cg.getNode(e.source);
        return listener ? [{ e, listener, place: String(meta(e).registeredAt ?? listener.filePath) }] : [];
      })
      .sort((a, b) => a.place.localeCompare(b.place, 'en', { numeric: true }))
      .map(({ listener, place }) => ({
        node: isCallable(listener) ? listener : undefined,
        text: isCallable(listener) ? `${label(listener)}  ${at(listener.filePath, listener.startLine)}` : `closure  ${place}`,
        when: '', shown: '',
      }));
  }
  const file = path.join(cg.getProjectRoot(), node.filePath);
  const lines = readLines(cg, node.filePath);
  const found = sitesOf(cg, node, lines);
  const asSite = (s: Site): CallSite => ({ line: s.line, column: s.column, ...(s.callee ? { callee: s.callee } : {}) });
  const spans = await callSpansForFile(file, node.language, found.map(asSite));
  const sites = inOrder(found.flatMap((site) => {
    const span = spans.get(siteKey(asSite(site)));
    if (!site.read) return [{ ...site, span }];
    const use = site.read(span?.text ?? '');
    return use ? [{ ...site, key: use.toLowerCase(), text: use + site.text, span }] : [];
  }));
  // The line of a site whose call could not be found there says nothing about when it runs.
  const guarded = sites.filter((s) => s.column !== null && (s.span || !s.callee));
  const guards = await guardsForFile(file, node.language, guarded.map(({ line, column }) => ({ line, column })));

  const steps = new Map<string, Step & { calls: number; whens: Map<string, string> }>();
  const counted = new Set<string>();
  for (const site of sites) {
    // One call linked to its table and to the client is one step.
    const place = `${site.key}@${site.line}:${site.column}`;
    if (counted.has(place)) continue;
    counted.add(place);
    const own = guarded.includes(site) ? guards.get(siteKey({ line: site.line, column: site.column })) ?? [] : [];
    const when = guardLabel(own);
    const shown = when.length <= MAX_CONDITION ? when : `${own.length > 2 ? '… && ' : ''}${guardLabel(own.slice(-2))}`;
    const before = steps.get(site.key);
    if (!before) {
      steps.set(site.key, { node: site.node, text: site.text, when, shown, calls: 1, whens: new Map([[when, shown]]) });
      continue;
    }
    // A helper called on every exit does not run only when its first call does.
    before.calls++;
    before.whens.set(when, shown);
    if (before.whens.has('') || before.whens.size > MAX_CONDITIONS) before.when = before.shown = '';
    else {
      before.when = [...before.whens.keys()].join(' / ');
      before.shown = [...before.whens.values()].join('  or if  ');
    }
  }
  const out = [...steps.values()].map((s) => (s.calls > 1 ? { ...s, text: s.text.replace(/  /, ` (${s.calls} calls)  `) } : s));

  const check = node.kind === 'route' ? await accessCheck(node, lines) : null;
  if (!check) return out;
  // The project's own check is a step to walk into; anything else is a line of text.
  const own = out.find((s) => s.node && new RegExp(`\\b${s.node.name}\\b['"]`).test(check.written));
  return [own ? { ...own, text: `access check: ${own.text}` } : { text: check.text, when: '', shown: '' }, ...out.filter((s) => s !== own)];
}

interface Item {
  step: Step;
  depth: number;
  inside: Item[];
  /** Steps that did not fit: how many. */
  left: number;
  /** Walked at another place of the outline. */
  again: boolean;
}

export async function buildFlowOutline(cg: GraphCall, entry: Node, maxLines = MAX_FLOW_LINES): Promise<string> {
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

  const asItems = (steps: Step[], depth: number): Item[] => steps.map((step) => ({ step, depth, inside: [], left: 0, again: false }));
  const top = asItems(await stepsFrom(cg, entry), 0);
  const dropped = Math.max(0, top.length - maxLines);
  top.length -= dropped;
  // A route's own steps are its handler's; a hook's are its listeners.
  // One listener is what the hook runs, as a handler is what a route runs.
  const own = entry.kind === 'route' || top.length === 1 ? 1 : 0;
  const walked: Node[] = [];
  const seen = new Set<string>([entry.id]);
  let room = maxLines - top.length;
  for (let level = top; level.length; level = level.flatMap((item) => item.inside)) {
    // What runs when something failed is opened with the room the rest leaves.
    for (const item of [...level].sort((a, b) => Number(/\bon error\b/.test(a.step.when)) - Number(/\bon error\b/.test(b.step.when)))) {
      const node = item.step.node;
      if (!node) continue;
      if (seen.has(node.id)) {
        item.again = true;
        continue;
      }
      seen.add(node.id);
      if (isCallable(node)) walked.push(node);
      const steps = await stepsFrom(cg, node);
      const whole = item.depth < own ? room
        : item.depth === own ? Math.min(room, MAX_INSIDE_MAIN)
          : item.depth + 1 < MAX_DEPTH && steps.length <= Math.min(room, MAX_INSIDE) ? steps.length : 0;
      item.inside = asItems(steps.slice(0, whole), item.depth + 1);
      item.left = steps.length - item.inside.length;
      room -= item.inside.length;
    }
  }

  // The file is named when it changes: `:27` is a line of the last one named.
  let file = '';
  const placed = (text: string): string => text.replace(/  (\S.*?)(:\d+)$/, (whole, name: string, line: string) => {
    if (name === file) return `  ${line}`;
    file = name;
    return whole;
  });
  const printed = new Set<string>();
  let more = dropped > 0;
  const print = (items: readonly Item[]): void => {
    let last = '';
    const repeated: string[] = [];
    for (const { step, depth, inside, left, again } of items) {
      // A logger called by every step is one line, not one for each.
      if (again && depth > own) {
        repeated.push(step.text.replace(/  .*$/, ''));
        continue;
      }
      const when = !step.when ? '' : step.when === last && step.when.length > LONG_CONDITION ? '  (same condition)' : `  only if ${step.shown}`;
      last = step.when;
      const note = again ? `  (its steps are ${printed.has(step.node!.id) ? 'above' : 'below'})` : left && !inside.length ? `  (${left} ${left === 1 ? 'step' : 'steps'} inside)` : '';
      lines.push(`${'  '.repeat(depth)}- ${placed(step.text)}${when}${note}`);
      if (step.node) printed.add(step.node.id);
      print(inside);
      if (left && inside.length) lines.push(`${'  '.repeat(depth + 1)}- +${left} more`);
      if (left) more = true;
    }
    if (repeated.length) lines.push(`${'  '.repeat(items[0]!.depth)}- also ${repeated.join(', ')}  (listed elsewhere here)`);
  };
  print(top);
  if (dropped) lines.push(`- +${dropped} more`);
  if (!top.length) lines.push('- nothing in the index follows from here');

  // A dispatch nobody could resolve is where the outline ends, not the flow.
  const stops = findDynamicBoundaries(cg, walked)
    // `$next($request)` hands on to the next middleware, listed here already.
    .flatMap((b) => b.sites.filter((s) => !/\$next\s*\(/.test(s.snippet)).map((s) => `- ${at(b.node.filePath, s.line)}  ${s.snippet}  (${s.label}, decided at run time)`))
    .slice(0, MAX_CALLERS);
  if (stops.length) lines.push('', 'The graph stops here:', ...stops);
  if (more) lines.push('', 'Not every step is opened. Ask for a name above to see inside it.');
  lines.push('', 'No code shown; ask for any name above to get its source. `:27` is a line of the file named last.');
  return lines.join('\n');
}
