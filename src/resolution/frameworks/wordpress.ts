/**
 * WordPress Framework Resolver
 *
 * `register_rest_route('ns/v1', '/items/(?P<id>\d+)', […])` → a route node per
 * method, `GET /wp-json/ns/v1/items/:id`. The synthesizer
 * (`wordpress-synthesizer.ts`) links each to its callbacks, and the cross-tier
 * pass links a script's request to the route.
 *
 * `get_option('x')`, `update_post_meta($id, 'x', …)`, `set_transient('x', …)` →
 * a node named after the key, which the synthesizer links its readers and
 * writers to.
 *
 * An Elementor `$this->add_control('x', …)` → a node named after the control,
 * which the synthesizer links its `get_settings_for_display()['x']` readers to.
 *
 * A literal hook name → one node named after it, which the synthesizer links
 * the code that fires it and the listeners registered on it to.
 */

import type { Node } from '../../types';
import type { FrameworkResolver, ResolutionContext } from '../types';
import { stripCommentsForRegex } from '../strip-comments';
import { argumentsAt } from '../tier-synthesizer';
import { makeLineAt } from '../synth-utils';
import { scanCall } from './express';
import { isTestPath } from '../../search/query-utils';

export const PHP_FILE = /\.(?:php|inc|module|install|theme)$/i;

/** A call of a plain (not member, not declared) function; match ends on its `(`. */
export const callRe = (names: string): RegExp => new RegExp(String.raw`(?<![\w$>:]|function\s)(?:${names})\s*\(`, 'g');
export const REGISTER = callRe('add_action|add_filter');
export const DISPATCH = callRe('do_action|do_action_ref_array|apply_filters|apply_filters_ref_array');

export interface RestRoute {
  line: number;
  method: string;
  path: string;
  /** The `callback` and `permission_callback` values, as written. */
  callbacks: string[];
}

const METHODS: Record<string, string> = {
  READABLE: 'GET',
  CREATABLE: 'POST',
  EDITABLE: 'POST,PUT,PATCH',
  DELETABLE: 'DELETE',
  ALLMETHODS: 'GET,POST,PUT,PATCH,DELETE',
};

/** The elements of the array written at the start of `text`; null when it is not one. */
export function elements(text: string): string[] | null {
  const head = /^(?:array\s*)?[[(]/.exec(text);
  if (!head) return null;
  const open = head[0].length - 1;
  const call = scanCall(text, open);
  if (!call) return null;
  const inner = call.structure.slice(1, -1);
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i <= inner.length; i++) {
    const c = inner[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (i === inner.length || (c === ',' && depth === 0)) {
      const item = text.slice(open + 1 + start, open + 1 + i).trim();
      if (item) out.push(item);
      start = i + 1;
    }
  }
  return out;
}

/** A quoted string with nothing interpolated, as written between its quotes. */
export const quoted = (arg: string | undefined): string | null => {
  const m = /^(?:'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\$]|\$(?![\w{]))*)")$/.exec(arg ?? '');
  return m ? (m[1] ?? m[2]!) : null;
};

export interface RestEndpoint {
  line: number;
  /** The first two arguments, as written. */
  namespace: string;
  route: string;
  /** The endpoint's `key => value` pairs, as written; null when built at run time. */
  values: Map<string, string> | null;
}

/** Every endpoint of every `register_rest_route` call in `safe` (comment-stripped PHP). */
export function restEndpoints(safe: string): RestEndpoint[] {
  const out: RestEndpoint[] = [];
  const lineOf = makeLineAt(safe, 1);
  for (const m of safe.matchAll(/(?<![\w$>:]|function\s)register_rest_route\s*\(/g)) {
    const [namespace = '', route = '', written] = argumentsAt(safe, m.index + m[0].length - 1) ?? [];
    const line = lineOf(m.index);
    const options = written ? elements(written) : null;
    // One endpoint, or a list of them beside keys such as `schema`.
    const endpoints = options?.filter((o) => /^(?:\[|array\s*\()/.test(o)) ?? [];
    for (const endpoint of endpoints.length ? endpoints.map(elements) : [options]) {
      const values = new Map<string, string>();
      for (const item of endpoint ?? []) {
        const pair = /^['"](\w+)['"]\s*=>\s*([\s\S]+)$/.exec(item);
        if (pair) values.set(pair[1]!, pair[2]!);
      }
      // Without a callback the options are elsewhere: a variable, a merge, a spread.
      out.push({ line, namespace, route, values: values.has('callback') ? values : null });
    }
  }
  return out;
}

/**
 * The routes `safe` registers.
 * shortcut: the namespace and route must be literals; a `self::NS` constant or
 * `$this->namespace` property names no route until one is read.
 */
export function restRoutes(safe: string): RestRoute[] {
  const out: RestRoute[] = [];
  for (const { line, values, ...written } of restEndpoints(safe)) {
    const namespace = quoted(written.namespace);
    const route = quoted(written.route);
    if (!namespace || route === null || !values) continue;
    const path = ['/wp-json', namespace, route.replace(/\(\?P<(\w+)>(?:[^()]|\([^()]*\))*\)/g, ':$1')]
      .map((part) => part.replace(/^\/+|\/+$/g, ''))
      .filter(Boolean)
      .join('/');
    const asked = values.get('methods') ?? 'GET';
    const constant = /WP_REST_Server::(\w+)/.exec(asked)?.[1];
    const methods = constant ? METHODS[constant] ?? 'GET' : asked;
    const callbacks = ['callback', 'permission_callback'].flatMap((k) => values.get(k) ?? []);
    for (const method of methods.toUpperCase().match(/\b(?:GET|POST|PUT|PATCH|DELETE)\b/g) ?? []) {
      out.push({ line, method, path: `/${path}`, callbacks });
    }
  }
  return out;
}

export type DataAccess = 'defines' | 'reads' | 'writes';

export interface DataUse {
  line: number;
  /** `option`, `post meta`, `site transient`, …, or `control <class>`. */
  store: string;
  key: string;
  access: DataAccess;
}

const DATA_CALL = /(?<![\w$>:]|function\s)(get|add|update|set|delete)_(site_)?(option|transient|post_meta|user_meta|term_meta)\s*\(/g;

/**
 * Every option, meta and transient call in `safe` that names its key literally.
 * shortcut: a key held in a constant or variable is skipped; read constants if plugins need it.
 */
export function dataUses(safe: string): DataUse[] {
  const out: DataUse[] = [];
  const lineOf = makeLineAt(safe, 1);
  for (const m of safe.matchAll(DATA_CALL)) {
    const [call, verb, site, subject] = m;
    const args = argumentsAt(safe, m.index + call.length - 1);
    const key = quoted(args?.[subject!.endsWith('_meta') ? 1 : 0]);
    if (!key) continue;
    out.push({
      line: lineOf(m.index),
      store: `${site ? 'site ' : ''}${subject!.replace('_', ' ')}`,
      key,
      access: verb === 'get' ? 'reads' : 'writes',
    });
  }
  return out;
}

/** `add_group_control` and a repeater's own `add_control` name no top-level setting. */
const CONTROL = /\$this\s*->\s*add_(?:responsive_)?control\s*\(/g;

/** Every Elementor control `safe` adds by a literal id, scoped to the class adding it. */
export function controlUses(safe: string): DataUse[] {
  const out: DataUse[] = [];
  const lineOf = makeLineAt(safe, 1);
  const classes = [...safe.matchAll(/^\s*(?:(?:final|abstract)\s+)?(?:class|trait)\s+(\w+)/gm)];
  for (const m of safe.matchAll(CONTROL)) {
    const key = quoted(argumentsAt(safe, m.index + m[0].length - 1)?.[0]);
    const cls = classes.filter((c) => c.index < m.index).pop()?.[1];
    if (key && cls) out.push({ line: lineOf(m.index), store: `control ${cls}`, key, access: 'defines' });
  }
  return out;
}

/** Ids of the key nodes. Name matching never lands on one (see `resolution/index.ts`). */
export const DATA_NODE_PREFIX = 'wp-data:';

/** One node per file and key; `callers` lists the files' definitions together. */
export const dataNodeId = (filePath: string, store: string, key: string): string =>
  `${DATA_NODE_PREFIX}${filePath}:${store}:${key}`;

function dataNodes(filePath: string, safe: string, now: number): Node[] {
  const nodes = new Map<string, Node>();
  for (const { line, store, key } of [...dataUses(safe), ...controlUses(safe)]) {
    const id = dataNodeId(filePath, store, key);
    if (nodes.has(id)) continue;
    nodes.set(id, {
      id,
      kind: 'constant',
      name: key,
      qualifiedName: `${filePath}::${store}:${key}`,
      signature: store.startsWith('control ') ? `Elementor control '${key}' in ${store.slice(8)}` : `WordPress ${store} key '${key}'`,
      filePath,
      startLine: line,
      endLine: line,
      startColumn: 0,
      endColumn: 0,
      language: 'php',
      updatedAt: now,
    });
  }
  return [...nodes.values()];
}

/** What a file must contain to be worth reading for keys. */
export const DATA_HINT = /_(?:option|transient|post_meta|user_meta|term_meta)\s*\(|add_(?:responsive_)?control\s*\(/;

/** WP-Cron calls that name a hook: the argument holding the name, and what the call does to it. */
export const CRON_CALLS: Record<string, [number, 'schedules' | 'names']> = {
  wp_schedule_event: [2, 'schedules'],
  wp_schedule_single_event: [1, 'schedules'],
  wp_next_scheduled: [0, 'names'],
  wp_clear_scheduled_hook: [0, 'names'],
  wp_unschedule_hook: [0, 'names'],
  wp_unschedule_event: [1, 'names'],
};
export const CRON = callRe(Object.keys(CRON_CALLS).join('|'));

/** The hook each WP-Cron call in comment-stripped `safe` names. */
export function cronUses(safe: string): Array<{ index: number; hook: string; access: 'schedules' | 'names' }> {
  return [...safe.matchAll(CRON)].flatMap((m) => {
    const [position, access] = CRON_CALLS[m[0].replace(/\s*\($/, '')]!;
    const hook = quoted(argumentsAt(safe, m.index + m[0].length - 1)?.[position]);
    return hook ? [{ index: m.index, hook, access }] : [];
  });
}

const HOOK_HINT = /add_action|add_filter|do_action|apply_filters|wp_(?:un)?schedule|_scheduled/;

/** Under `DATA_NODE_PREFIX`, so name matching never lands on a hook either. */
export const hookNodeId = (name: string): string => `${DATA_NODE_PREFIX}hook:${name}`;

/**
 * One node per literal hook name, in the first file that fires or schedules it,
 * else the first that registers on it, else the first that only names it; a test
 * file's line only when no other has one. A hook only registered on, and sharing its name
 * with a function or class (core's `init`), gets none: the two would read as one.
 */
function hookNodes(context: ResolutionContext): Node[] {
  type Place = { file: string; line: number };
  const tier = () => ({ fired: new Map<string, Place>(), registered: new Map<string, Place>(), named: new Map<string, Place>() });
  const own = tier();
  const tests = tier();
  for (const file of [...context.getAllFiles()].sort()) {
    const content = PHP_FILE.test(file) ? context.readFile(file) : null;
    if (!content || !HOOK_HINT.test(content)) continue;
    const safe = stripCommentsForRegex(content, 'php');
    const lineOf = makeLineAt(safe, 1);
    const { fired, registered, named } = isTestPath(file) ? tests : own;
    for (const [calls, found] of [[DISPATCH, fired], [REGISTER, registered]] as const) {
      for (const m of safe.matchAll(calls)) {
        const name = quoted(argumentsAt(safe, m.index + m[0].length - 1)?.[0]);
        if (name && !found.has(name)) found.set(name, { file, line: lineOf(m.index) });
      }
    }
    // A scheduled hook is fired by cron, so it gets a node like a fired one.
    for (const { index, hook, access } of cronUses(safe)) {
      const found = access === 'schedules' ? fired : named;
      if (!found.has(hook)) found.set(hook, { file, line: lineOf(index) });
    }
  }
  // Later entries win.
  const places = new Map([tests, own].flatMap((t) => [...t.named, ...t.registered, ...t.fired]));
  const real = (name: string): boolean => [own, tests].some((t) => t.fired.has(name) || t.named.has(name));
  for (const name of places.keys()) {
    if (!real(name) && context.getNodesByName(name).some((n) => n.kind === 'function' || n.kind === 'method' || n.kind === 'class')) {
      places.delete(name);
    }
  }
  const now = Date.now();
  return [...places].map(([name, { file, line }]): Node => ({
    id: hookNodeId(name),
    kind: 'constant',
    name,
    qualifiedName: `${file}::hook:${name}`,
    signature: `WordPress hook '${name}'`,
    filePath: file,
    startLine: line,
    endLine: line,
    startColumn: 0,
    endColumn: 0,
    language: 'php',
    updatedAt: now,
  }));
}

export const wordpressResolver: FrameworkResolver = {
  name: 'wordpress',
  languages: ['php'],

  detect(context) {
    return context.getAllFiles().some((f) => {
      const content = f.endsWith('.php') ? context.readFile(f) : null;
      return !!content && (content.includes('register_rest_route') || HOOK_HINT.test(content) || /\b(?:get|update)_(?:option|transient|post_meta|user_meta|term_meta)\s*\(|\$this\s*->\s*add_(?:responsive_)?control\s*\(/.test(content));
    });
  },

  resolve: () => null,

  crossFileNodes: (context) => ({
    nodes: hookNodes(context),
    references: [],
    kind: 'constant',
    owns: (node) => node.id.startsWith(hookNodeId('')),
  }),

  extract(filePath, content) {
    const rest = content.includes('register_rest_route');
    if (!rest && !DATA_HINT.test(content)) return { nodes: [], references: [] };
    const now = Date.now();
    const safe = stripCommentsForRegex(content, 'php');
    const nodes = (rest ? restRoutes(safe) : []).map(
      (r): Node => ({
        id: `route:${filePath}:${r.line}:${r.method}:${r.path}`,
        kind: 'route',
        name: `${r.method} ${r.path}`,
        qualifiedName: `${filePath}::${r.method}:${r.path}`,
        filePath,
        startLine: r.line,
        endLine: r.line,
        startColumn: 0,
        endColumn: 0,
        language: 'php',
        updatedAt: now,
      }),
    );
    return { nodes: nodes.concat(dataNodes(filePath, safe, now)), references: [] };
  },
};
