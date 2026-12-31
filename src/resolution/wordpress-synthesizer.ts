/**
 * WordPress wiring the parser cannot see: a string on one side, a callable
 * registered under that string on the other.
 *
 *  - `wp-hook`: `do_action('x')` / `apply_filters('x')` → every callable the
 *    project passes to `add_action('x', …)` / `add_filter('x', …)`.
 *  - `wp-ajax`: a script's `action: 'x'` → the callables on `wp_ajax_x` /
 *    `wp_ajax_nopriv_x`.
 *
 *  - `wp-rest`: a `register_rest_route` route → its `callback` and
 *    `permission_callback`.
 *  - `wp-template`: `get_template_part`, `locate_template` and
 *    `wc_get_template` → the template file.
 *  - `wp-data`: a function that reads or writes an option, meta or transient
 *    key → the key, with `access`. An Elementor control is such a key: the
 *    method adding it `defines` it, a method reading the setting `reads` it.
 *    A Laravel config, env or cache key is one too (frameworks/laravel-keys.ts).
 *  - `wp-widget`: `->register(new X())` → X's `register_controls` and `render`.
 *
 *  - `wp-data` again, for the node named after a hook: `fires` from the code
 *    that runs it, `listens to` from each registered callback, or from where a
 *    closure is registered.
 *
 * Only a literal name pairs; a name built at run time links nothing.
 */

import type { Edge, Node } from '../types';
import type { ResolutionContext } from './types';
import type { MaybeYield } from './cooperative-yield';
import { stripCommentsForRegex } from './strip-comments';
import { argumentsAt } from './call-arguments';
import { DATA_HINT, DISPATCH, PHP_FILE, REGISTER, callRe, closureNodeId, codeCalls, controlUses, cronUses, dataNodeId, dataUses, hookNodeId, phpConstants, phpString, restRoutes, TABLE_HINT, tableNodeId, tableUses, type DataAccess } from './frameworks/wordpress';
import { enclosingFn, makeLineAt } from './synth-utils';
import { ownDefinitions, standInFiles, type OwnDefinitions } from './wordpress-stand-ins';
import { loadKeyMethods } from '../project-config';
import { APP_KEY_PREFIX } from '../utils';
import { appKeyId, appKeyUses } from './frameworks/laravel-keys';

/** Scripts, and PHP templates for their inline ones. A minified copy would double every edge. */
const SCRIPT_FILE = /(?<!\.min)\.(?:m?[jt]sx?|php|vue)$/i;
/** `action: 'x'`, `formData.append('action', 'x')`, `…?action=x`; group 1, 2 or 3 is the name. */
const AJAX_SEND = /(?<![\w$])action['"]?\s*:\s*['"]([\w-]+)['"]|\.(?:append|set)\(\s*['"]action['"]\s*,\s*['"]([\w-]+)['"]|[?&]action=([\w-]+)/g;
/** shortcut: a hook with more callbacks than this links the first ones only; raise if a real plugin hits it. */
const MAX_PER_NAME = 40;
/** Uses of one key kept per function: enough to tell a read from the write after it. */
const MAX_USES = 12;

const TEMPLATE = callRe('get_template_part|locate_template|wc_get_template');

const WIDGET = /->\s*(register|register_widget_type)\s*\(\s*new\s+\\?([\w\\]+)/g;
const SETTINGS = String.raw`\$this\s*->\s*get_settings(?:_for_display)?\s*\(`;

/** Each setting id a method body reads, with where. */
function settingsRead(body: string): Array<{ key: string; index: number }> {
  const vars = [...body.matchAll(new RegExp(String.raw`(\$\w+)\s*=\s*${SETTINGS}\s*\)\s*;`, 'g'))].map((m) => `\\${m[1]}`);
  // `$s['id']`, `get_settings_for_display()['id']`, `get_settings_for_display('id')`; not `$s['id'] = …`.
  const bases = [String.raw`${SETTINGS}\s*\)`, ...vars].join('|');
  const read = new RegExp(String.raw`(?:(?:${bases})\s*\[\s*|${SETTINGS}\s*)['"]([\w-]+)['"](?!\s*\]\s*=(?!=))`, 'g');
  return [...body.matchAll(read)].map((m) => ({ key: m[1]!, index: m.index }));
}

/** The class or trait of this file a line is written in. */
const classAt = (nodes: readonly Node[], line: number): Node | undefined =>
  nodes.filter((n) => (n.kind === 'class' || n.kind === 'trait') && n.startLine <= line && n.endLine >= line).pop();

/** The control `key` as the class, or one it inherits from, adds it. */
function controlOf(ctx: ResolutionContext, cls: Node, key: string): Node | null {
  const seen = new Set<string>();
  const level: Node[] = [cls];
  for (const type of level) {
    if (seen.has(type.id) || seen.size > 8) continue;
    seen.add(type.id);
    const id = dataNodeId(type.filePath, `control ${type.name}`, key);
    const own = ctx.getNodesInFile(type.filePath).find((n) => n.id === id);
    if (own) return own;
    level.push(...(ctx.getSupertypeNodes?.(type.id) ?? []));
  }
  return null;
}

/** The template paths a call asks for, the preferred first; one list per template. */
function templatesAsked(fn: string, args: string[]): string[][] {
  if (fn === 'get_template_part') {
    const slug = literal(args[0]);
    const name = /^(?:|null|''|"")$/.test(args[1] ?? '') ? '' : literal(args[1]);
    if (!slug || name === null) return [];
    return [name ? [`${slug}-${name}.php`, `${slug}.php`] : [`${slug}.php`]];
  }
  if (fn === 'locate_template') {
    const written = /^(?:\[|array\s*\()([\s\S]*)[\])]$/.exec(args[0] ?? '');
    const names = written ? written[1]!.split(',').map((n) => n.trim()) : [args[0]];
    return names.flatMap((n) => {
      const file = literal(n);
      return file ? [[file]] : [];
    });
  }
  // WooCommerce: a plugin ships `templates/x.php`, a theme overrides it in `woocommerce/x.php`.
  const file = literal(args[0]);
  return file ? [[`woocommerce/${file}`, `templates/${file}`, file]] : [];
}

/** The first candidate found in a directory above the caller, nearest directory first per candidate. */
function templateFile(files: ReadonlySet<string>, from: string, candidates: string[]): string | null {
  const dirs = from.split('/').slice(0, -1);
  for (const candidate of candidates) {
    const rel = candidate.replace(/^\/+/, '');
    for (let depth = dirs.length; depth >= 0; depth--) {
      const path = [...dirs.slice(0, depth), rel].join('/');
      if (files.has(path)) return path;
    }
  }
  return null;
}

/** The text of a string argument that is one literal with nothing interpolated; else null. */
export function literal(arg: string | undefined): string | null {
  const m = /^(?:'([^'\\$]*)'|"([^"\\$]*)")$/.exec(arg ?? '');
  return m ? (m[1] ?? m[2]!) : null;
}

interface PhpFile {
  file: string;
  safe: string;
  nodes: Node[];
  lineOf: (idx: number) => number;
  /** Whether a file is a test script that stands in for WordPress and for parts of the plugin. */
  own: OwnDefinitions;
}

/** The function a line runs in, or the file itself for top-level code. */
function sourceAt(nodes: readonly Node[], line: number): Node | null {
  return enclosingFn(nodes, line) ?? nodes.find((n) => n.kind === 'file') ?? null;
}

const only = <T>(xs: T[]): T | null => (xs.length === 1 ? xs[0]! : null);

/** A method on the class, its own or an inherited one. */
function methodOf(ctx: ResolutionContext, cls: Node, name: string): Node | null {
  const seen = new Set<string>();
  const level: Node[] = [cls];
  for (const type of level) {
    if (seen.has(type.id) || seen.size > 8) continue;
    seen.add(type.id);
    const own = ctx.getNodesInFile(type.filePath).find(
      (n) => n.kind === 'method' && n.name === name && n.qualifiedName === `${type.qualifiedName}::${name}`,
    );
    if (own) return own;
    level.push(...(ctx.getSupertypeNodes?.(type.id) ?? []));
  }
  return null;
}

const STRING_CALLABLE = /^['"]\\?(?:([A-Za-z_][\w\\]*)::)?([A-Za-z_]\w*)['"]$/;
const ARRAY_CALLABLE = /^(?:\[|array\s*\()\s*(\$this|__CLASS__|(?:\\?[\w\\]+)::class|['"][\w\\]+['"])\s*,\s*['"](\w+)['"]\s*,?\s*[\])]$/;

/** `my_guard('render_card', …)`: a helper wrapping the callback, named by its first argument. */
const WRAPPED_CALLABLE = /^(?!array\s*\()(?:\$this->|[\w\\]+::)?\\?[\w\\]+\s*\(\s*('[\w:]+'|"[\w:]+")\s*[,)]/;

/** The one definition a name written in `php` means: the file's own, else the only one that is no test script's stand-in. */
const meant = (php: PhpFile, found: Node[]): Node | null =>
  only(found.filter((n) => n.filePath === php.file)) ?? php.own.pick(found) ?? only(found);

/** The project function or method a callable argument names; null unless exactly one. */
function callableNode(ctx: ResolutionContext, php: PhpFile, arg: string, line: number): Node | null {
  const str = STRING_CALLABLE.exec(arg);
  if (str && !str[1]) {
    return meant(php, ctx.getNodesByName(str[2]!).filter((n) => n.kind === 'function' && n.language === 'php'));
  }
  const arr = str ? null : ARRAY_CALLABLE.exec(arg);
  if (!str && !arr) {
    const wrapped = WRAPPED_CALLABLE.exec(arg.trim());
    return wrapped ? callableNode(ctx, php, wrapped[1]!, line) : null;
  }
  const receiver = str ? str[1]! : arr![1]!;
  const method = str ? str[2]! : arr![2]!;
  let cls: Node | null | undefined;
  if (/^(?:\$this|__CLASS__|self::class|static::class)$/.test(receiver)) {
    cls = classAt(php.nodes, line);
  } else {
    const name = receiver.replace(/::class$|['"]/g, '').split('\\').pop()!;
    cls = meant(php, ctx.getNodesByName(name).filter((n) => n.kind === 'class' && n.language === 'php'));
  }
  return cls ? methodOf(ctx, cls, method) : null;
}

export async function wordpressEdges(ctx: ResolutionContext, onYield: MaybeYield): Promise<Edge[]> {
  const edges: Edge[] = [];
  const seen = new Set<string>();
  const add = (source: Node, target: Node, kind: Edge['kind'], line: number, metadata: Record<string, unknown>): void => {
    const key = `${source.id}>${target.id}`;
    if (source.id === target.id || seen.has(key)) return;
    seen.add(key);
    edges.push({ source: source.id, target: target.id, kind, line, provenance: 'heuristic', metadata });
  };

  const hooks = new Map<string, Array<{ target: Node; at: string }>>();
  const dispatches: Array<{ hook: string; source: Node; line: number; access?: string }> = [];
  const mentions: Array<{ hook: string; source: Node; line: number }> = [];
  const listeners: Array<{ hook: string; source: Node; line: number; at: string }> = [];

  const data = new Map<string, { source: Node; target: Node; line: number; key: string; store: string; uses: Array<[number, string]> }>();

  const use = (source: Node, target: Node, line: number, key: string, store: string, access: DataAccess): void => {
    const pair = `${source.id}>${target.id}`;
    if (!data.has(pair)) data.set(pair, { source, target, line, key, store, uses: [] });
    data.get(pair)!.uses.push([line, access]);
  };

  const own = ownDefinitions(standInFiles((file) => ctx.getNodesInFile(file)), () => ctx.getAllFiles());
  const keyMethods = loadKeyMethods(ctx.getProjectRoot());
  let scanned = 0;
  let files: ReadonlySet<string> | undefined;
  for (const file of ctx.getAllFiles()) {
    if ((++scanned & 15) === 0) await onYield();
    if (!PHP_FILE.test(file)) continue;
    const content = ctx.readFile(file);
    if (!content) continue;
    const appUses = appKeyUses(content, keyMethods);
    if (!(appUses.length || /add_action|add_filter|do_action|apply_filters|wp_(?:un)?schedule|_scheduled|register_rest_route|_template|get_settings|register(?:_widget_type)?\s*\(\s*new\b/.test(content) || TABLE_HINT.test(content) || DATA_HINT.test(content))) continue;
    const safe = stripCommentsForRegex(content, 'php');
    const php: PhpFile = { file, safe, nodes: ctx.getNodesInFile(file), lineOf: makeLineAt(safe, 1), own };
    const constants = phpConstants(safe);
    let functions: Map<string, Node> | null = null;
    const closureOf = (id: string | null): Node | undefined =>
      id ? (functions ??= new Map(php.nodes.filter((n) => n.kind === 'function').map((n) => [n.id, n]))).get(id) : undefined;
    for (const m of codeCalls(safe, REGISTER)) {
      const args = argumentsAt(safe, m.index! + m[0].length - 1);
      const hook = phpString(args?.[0], constants);
      if (!hook || !args![1]) continue;
      const line = php.lineOf(m.index!);
      const target = closureOf(closureNodeId(file, safe, args![1], m.index!)) ?? callableNode(ctx, php, args![1], line);
      // A callback of another shape has no node: the code that registers it stands for it.
      const listener = target ?? sourceAt(php.nodes, line);
      if (listener) listeners.push({ hook, source: listener, line, at: `${file}:${line}` });
      if (!target) continue;
      if (!hooks.has(hook)) hooks.set(hook, []);
      hooks.get(hook)!.push({ target, at: `${file}:${line}` });
    }
    for (const { line, store, key, access } of [...dataUses(safe), ...controlUses(safe)]) {
      const source = sourceAt(php.nodes, line);
      const target = php.nodes.find((n) => n.id === dataNodeId(file, store, key));
      if (source && target) use(source, target, line, key, store, access);
    }
    for (const { line, store, key, access } of tableUses(safe)) {
      const source = sourceAt(php.nodes, line);
      const target = ctx.getNodesByName(key).find((n) => n.id === tableNodeId(key));
      if (source && target) use(source, target, line, key, store, access);
    }
    // One lookup per use: a config file names hundreds of keys.
    const byId = appUses.length ? new Map(php.nodes.map((n) => [n.id, n])) : null;
    for (const { line, store, key, access } of appUses) {
      const source = sourceAt(php.nodes, line);
      const target = byId!.get(appKeyId(file, store, key));
      if (source && target) use(source, target, line, key, store, access);
    }
    if (safe.includes('get_settings')) {
      const lines = safe.split('\n');
      for (const method of php.nodes.filter((n) => n.kind === 'method')) {
        const cls = classAt(php.nodes, method.startLine);
        if (!cls) continue;
        const body = lines.slice(method.startLine - 1, method.endLine).join('\n');
        const lineOf = makeLineAt(body, method.startLine);
        for (const { key, index } of settingsRead(body)) {
          const target = controlOf(ctx, cls, key);
          if (target) use(method, target, lineOf(index), key, 'control', 'reads');
        }
      }
    }
    for (const m of safe.matchAll(WIDGET)) {
      const name = m[2]!.split('\\').pop()!;
      const cls = meant(php, ctx.getNodesByName(name).filter((n) => n.kind === 'class' && n.language === 'php'));
      if (!cls) continue;
      const controls = methodOf(ctx, cls, 'register_controls') ?? methodOf(ctx, cls, '_register_controls');
      // `->register(new X)` registers many things; a widget is the one with controls.
      if (!controls && m[1] === 'register') continue;
      const line = php.lineOf(m.index);
      const source = sourceAt(php.nodes, line);
      if (!source) continue;
      for (const target of [controls, methodOf(ctx, cls, 'render')]) {
        if (target) add(source, target, 'calls', line, { synthesizedBy: 'wp-widget', event: name, registeredAt: `${file}:${line}` });
      }
    }
    for (const route of restRoutes(safe)) {
      const node = php.nodes.find(
        (n) => n.kind === 'route' && n.startLine === route.line && n.qualifiedName === `${file}::${route.method}:${route.path}`,
      );
      if (!node) continue;
      for (const written of route.callbacks) {
        const target = closureOf(closureNodeId(file, safe, written, route.index)) ?? callableNode(ctx, php, written, route.line);
        if (target) add(node, target, 'references', route.line, { synthesizedBy: 'wp-rest', event: node.name, registeredAt: `${file}:${route.line}` });
      }
    }
    for (const m of safe.matchAll(TEMPLATE)) {
      const open = m.index + m[0].length - 1;
      const fn = m[0].slice(0, -1).trim();
      const line = php.lineOf(m.index);
      const source = sourceAt(php.nodes, line);
      if (!source) continue;
      for (const candidates of templatesAsked(fn, argumentsAt(safe, open) ?? [])) {
        files ??= new Set(ctx.getAllFiles());
        const path = templateFile(files, file, candidates);
        const target = path ? ctx.getNodesInFile(path).find((n) => n.kind === 'file') : undefined;
        if (target) add(source, target, 'references', line, { synthesizedBy: 'wp-template', event: path, registeredAt: `${file}:${line}` });
      }
    }
    for (const m of codeCalls(safe, DISPATCH)) {
      const hook = phpString(argumentsAt(safe, m.index! + m[0].length - 1)?.[0], constants);
      if (!hook) continue;
      const line = php.lineOf(m.index!);
      const source = sourceAt(php.nodes, line);
      if (source) dispatches.push({ hook, source, line });
    }
    for (const { index, hook, access } of cronUses(safe)) {
      const line = php.lineOf(index);
      const source = sourceAt(php.nodes, line);
      if (!source) continue;
      if (access === 'schedules') dispatches.push({ hook, source, line, access });
      else mentions.push({ hook, source, line });
    }
  }

  for (const { source, target, line, key, store, uses } of data.values()) {
    const access = [...new Set(uses.map(([, how]) => how))].sort().join(' and ');
    // One edge stands for every use: `uses` has the line and the access of each.
    add(source, target, 'references', line, { synthesizedBy: 'wp-data', event: key, store: store.split(' ')[0] === 'control' ? 'control' : store, access, ...(uses.length > 1 ? { uses: uses.sort((a, b) => a[0] - b[0]).slice(0, MAX_USES) } : {}), ...(target.id.startsWith(APP_KEY_PREFIX) ? { app: true } : {}) });
  }

  const named = (hook: string, source: Node, kind: Edge['kind'], line: number, access: string, at?: string): void => {
    const node = ctx.getNodesByName(hook).find((n) => n.id === hookNodeId(hook));
    if (node) add(source, node, kind, line, { synthesizedBy: 'wp-data', event: hook, store: 'hook', access, registeredAt: at });
  };
  // The edge's line is one of the listener's file; `registeredAt` says where it is registered.
  for (const { hook, source, line, at } of listeners) {
    named(hook, source, 'references', at === `${source.filePath}:${line}` ? line : source.startLine, 'listens to', at);
  }
  for (const { hook, source, line, access = 'fires' } of dispatches) {
    named(hook, source, 'calls', line, access);
    for (const { target, at } of (hooks.get(hook) ?? []).slice(0, MAX_PER_NAME)) {
      add(source, target, 'calls', line, { synthesizedBy: 'wp-hook', event: hook, registeredAt: at });
    }
  }
  for (const { hook, source, line } of mentions) named(hook, source, 'references', line, 'names');
  const ajax = new Map<string, Array<{ target: Node; at: string }>>();
  for (const [hook, handlers] of hooks) {
    const action = /^wp_ajax_(?:nopriv_)?(.+)$/.exec(hook)?.[1];
    if (action) ajax.set(action, [...(ajax.get(action) ?? []), ...handlers]);
  }
  if (ajax.size) {
    for (const file of ctx.getAllFiles()) {
      if ((++scanned & 15) === 0) await onYield();
      if (!SCRIPT_FILE.test(file)) continue;
      const content = ctx.readFile(file);
      if (!content || !content.includes('action')) continue;
      const safe = stripCommentsForRegex(content, PHP_FILE.test(file) ? 'php' : 'typescript');
      const nodes = ctx.getNodesInFile(file);
      const lineOf = makeLineAt(safe, 1);
      for (const m of safe.matchAll(AJAX_SEND)) {
        const action = (m[1] ?? m[2] ?? m[3])!;
        const handlers = ajax.get(action);
        if (!handlers) continue;
        const line = lineOf(m.index);
        const source = sourceAt(nodes, line);
        if (!source) continue;
        for (const { target, at } of handlers.slice(0, MAX_PER_NAME)) {
          add(source, target, 'calls', line, { synthesizedBy: 'wp-ajax', event: action, registeredAt: at });
        }
      }
    }
  }
  return edges;
}
