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
 * A `$wpdb->insert($wpdb->prefix . 'x', …)`, the table a SQL string of a `$wpdb`
 * call names, and `CREATE TABLE` → a node named after the table, linked likewise.
 *
 * A literal hook name → one node named after it, which the synthesizer links
 * the code that fires it and the listeners registered on it to.
 */

import type { Node } from '../../types';
import type { FrameworkResolver, ResolutionContext } from '../types';
import { inPhpString, stripCommentsForRegex } from '../strip-comments';
import { argumentsAt } from '../call-arguments';
import { makeLineAt, placeAt } from '../synth-utils';
import { scanCall } from './express';
import { isTestPath } from '../../search/query-utils';
import { standInFiles } from '../wordpress-stand-ins';

export const PHP_FILE = /\.(?:php|inc|module|install|theme)$/i;

/** A call of a plain (not member, not declared) function; match ends on its `(`. */
export const callRe = (names: string): RegExp => new RegExp(String.raw`(?<![\w$>:]|function\s)(?:${names})\s*\(`, 'g');
export const REGISTER = callRe('add_action|add_filter');
export const DISPATCH = callRe('do_action|do_action_ref_array|apply_filters|apply_filters_ref_array');
/** The calls `re` finds that are code: one written inside a string or a heredoc registers and fires nothing. */
export const codeCalls = (safe: string, re: RegExp): RegExpMatchArray[] =>
  [...safe.matchAll(re)].filter((m) => !inPhpString(safe, m.index!));

export interface RestRoute {
  line: number;
  /** Where the `register_rest_route` call starts. */
  index: number;
  method: string;
  path: string;
  /** The `callback` and `permission_callback` values, as written. */
  callbacks: string[];
  callback?: string;
  /** The `permission_callback` value, as written; absent when the route has none. */
  permission?: string;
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

/**
 * The string constants `safe` defines, by name, and a class's by `Class::NAME`
 * too; a name given two values names none.
 */
export function phpConstants(safe: string): Map<string, string> {
  const out = new Map<string, string>();
  const twice = new Set<string>();
  let type = '';
  const add = (name: string, value: string): void => {
    if (out.has(name) && out.get(name) !== value) twice.add(name);
    out.set(name, value);
  };
  for (const m of safe.matchAll(/\bconst\s+(?:string\s+)?(\w+)\s*=\s*(['"])([^'"\\$]*)\2|\bdefine\s*\(\s*['"](\w+)['"]\s*,\s*(['"])([^'"\\$]*)\5|^[ \t]*(?:(?:final|abstract|readonly)\s+)*(?:class|interface|trait|enum)\s+(\w+)/gm)) {
    if (m[7]) {
      type = m[7];
      continue;
    }
    const value = (m[3] ?? m[6])!;
    add((m[1] ?? m[4])!, value);
    if (m[1] && type) add(`${type}::${m[1]}`, value);
  }
  for (const name of twice) out.delete(name);
  return out;
}

/**
 * The string an argument is: a literal, a constant of the same file, or those
 * joined with `.` (`'wp_ajax_' . self::ACTION`). Null when anything else is in it.
 * shortcut: a constant of another file names nothing here; a REST namespace is
 * finished in `postExtract`, a hook name could be too if plugins need it.
 */
export function phpString(arg: string | undefined, constants: ReadonlyMap<string, string>): string | null {
  const literal = quoted(arg);
  if (literal !== null || !arg || constants.size === 0) return literal;
  const part = /\s*(?:'([^'\\]*)'|"([^"\\$]*)"|((?:\\?\w+::)?[A-Za-z_]\w*))\s*(\.|$)/y;
  let out = '';
  for (;;) {
    const m = part.exec(arg);
    const value = m && (m[1] ?? m[2] ?? constantValue(m[3]!, constants));
    if (!m || value === undefined || value === null) return null;
    out += value;
    if (!m[4]) return out;
  }
}

/** `NAME`, `self::NAME` or `Other::NAME`; another class's constant is never the file's own of that name. */
const constantValue = (written: string, constants: ReadonlyMap<string, string>): string | undefined =>
  constants.get(written.replace(/^\\|^(?:self|static|parent)::/g, ''));

/** What the variables and properties of a file are given, as written, in the order written. */
type PhpValues = Map<string, Array<{ index: number; value: string }>>;

const ASSIGNED = /(?:\$this->|(?:self|static)::\$|\$)(\w+)\s*=(?![=>])\s*|\b(?:public|protected|private|var|static)\s+(?:static\s+)?(?:\??\w+\s+)?\$(\w+)\s*=\s*/g;

const statement = (text: string): string => /^[^;]*/.exec(text)![0];

function phpValues(safe: string): PhpValues {
  const out: PhpValues = new Map();
  for (const m of safe.matchAll(ASSIGNED)) {
    const name = m[2] ? `->${m[2]}` : /^\$(?!this->)/.test(m[0]) ? m[1]! : `->${m[1]}`;
    const at = m.index + m[0].length;
    if (!out.has(name)) out.set(name, []);
    const given = out.get(name)!;
    // Enough for a namespace or an argument list; what is longer is read as unknown.
    const value = safe.slice(at, at + 4000);
    // Of a property only whether it has one value matters: the first, and one that differs.
    if (name.startsWith('->') && (given.length > 1 || (given[0] && statement(given[0].value) === statement(value)))) continue;
    given.push({ index: m.index, value });
  }
  return out;
}

/** The value `$name`, `$this->name` or `self::$name` has at `index`: a property's only one, a variable's nearest above. */
function valueOf(written: string, values: PhpValues, index: number): string | null {
  const m = /^(?:(\$this->|(?:self|static)::\$)|\$)(\w+)$/.exec(written);
  if (!m) return null;
  const given = values.get(m[1] ? `->${m[2]}` : m[2]!) ?? [];
  if (m[1]) return given.length === 1 ? given[0]!.value : null;
  let low = 0;
  for (let high = given.length; low < high;) {
    const middle = (low + high) >> 1;
    if (given[middle]!.index < index) low = middle + 1;
    else high = middle;
  }
  return low > 0 ? given[low - 1]!.value : null;
}

/** The parts of a value joined with `.`, up to where it ends. */
function joinedParts(text: string): string[] {
  const parts = [''];
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === "'" || c === '"') {
      let end = i + 1;
      while (end < text.length && text[end] !== c) end += text[end] === '\\' ? 2 : 1;
      parts[parts.length - 1] += text.slice(i, end + 1);
      i = end;
      continue;
    }
    if (depth === 0 && /[;,)\]]/.test(c)) break;
    if (/[([{]/.test(c)) depth++;
    else if (/[)\]}]/.test(c)) depth--;
    if (c === '.' && depth === 0) parts.push('');
    else parts[parts.length - 1] += c;
  }
  return parts.map((part) => part.trim());
}

/** `class_exists('Shop_Api') ? Shop_Api::NS : 'shop/v1'`: what it is once the class is there. */
const FALLBACK = String.raw`(?:class_exists|defined)\s*\([^()]*\)\s*\?\s*([\w\\]+(?:::\w+)?)\s*:\s*(?:'[^']*'|"[^"]*")`;
const WITH_FALLBACK = new RegExp(String.raw`\(\s*${FALLBACK}\s*\)|${FALLBACK}`, 'g');

/**
 * A path as far as the file says it: a part it does not is `:name` in a route
 * and `{as written}` in a namespace, where `{Other::NS}` waits for the file
 * defining it (see `postExtract`).
 */
function pathText(source: string, constants: ReadonlyMap<string, string>, values: PhpValues, index: number, unknown: (part: string) => string, depth = 0): string {
  const variable = (name: string): string => {
    const value = depth < 3 ? valueOf(name, values, index) : null;
    return value === null || /^(?:array\s*\(|\[|function\b)/.test(value) ? unknown(name) : pathText(value, constants, values, index, unknown, depth + 1);
  };
  const written = source.replace(WITH_FALLBACK, (_, inside?: string, alone?: string) => inside ?? alone!);
  return joinedParts(written).map((part) => {
    const literal = quoted(part);
    if (literal !== null) return literal;
    if (part.startsWith('"')) return part.slice(1, -1).replace(/\{?(\$\w+(?:->\w+)?)\}?/g, (_, name: string) => variable(name));
    if (/^(?:\$|(?:self|static)::\$)/.test(part)) return variable(part);
    return constantValue(part, constants) ?? unknown(part);
  }).join('');
}

/** `{SX_Api::NS}`: what is written, without what a path is split on. */
const unknownNamespace = (part: string): string => `{${part.replace(/[\s/{}]+/g, '')}}`;
const unknownSegment = (part: string): string => `:${/(\w+)\W*$/.exec(part)?.[1] ?? 'value'}`;

/** The `key => value` options of `written`: an array, a variable holding one, or several merged. */
function optionsOf(written: string | undefined, values: PhpValues, index: number, depth = 0): string[] | null {
  if (!written || depth > 3) return null;
  const list = elements(written);
  if (list) return list;
  if (/^\$/.test(written)) return optionsOf(valueOf(written, values, index) ?? undefined, values, index, depth + 1);
  const merged = /^(?:array_merge|array_replace|wp_parse_args)\s*\(/.exec(written);
  if (!merged) return null;
  const all = (argumentsAt(written, merged[0].length - 1) ?? []).flatMap((arg) => optionsOf(arg, values, index, depth + 1) ?? []);
  return all.length > 0 ? all : null;
}

export interface RestEndpoint {
  line: number;
  index: number;
  /** The first two arguments, as written. */
  namespace: string;
  route: string;
  /** The endpoint's `key => value` pairs, as written; null when built at run time. */
  values: Map<string, string> | null;
}

/** Every endpoint of every `register_rest_route` call in `safe` (comment-stripped PHP). */
export function restEndpoints(safe: string, given: PhpValues = phpValues(safe)): RestEndpoint[] {
  const out: RestEndpoint[] = [];
  const lineOf = makeLineAt(safe, 1);
  for (const m of safe.matchAll(/(?<![\w$>:]|function\s)register_rest_route\s*\(/g)) {
    const [namespace = '', route = '', written] = argumentsAt(safe, m.index + m[0].length - 1) ?? [];
    const line = lineOf(m.index);
    const options = optionsOf(written, given, m.index);
    // One endpoint, or a list of them beside keys such as `schema`.
    const endpoints = options?.filter((o) => /^(?:\[|array\s*\()/.test(o)) ?? [];
    for (const endpoint of endpoints.length ? endpoints.map(elements) : [options]) {
      const values = new Map<string, string>();
      for (const item of endpoint ?? []) {
        const pair = /^['"](\w+)['"]\s*=>\s*([\s\S]+)$/.exec(item);
        if (pair) values.set(pair[1]!, pair[2]!);
      }
      // Without a callback the options are elsewhere: a variable, a merge, a spread.
      out.push({ line, index: m.index, namespace, route, values: values.has('callback') ? values : null });
    }
  }
  return out;
}

/**
 * The routes `safe` registers. A part of the path decided at run time is a
 * parameter of it; one whose options are is a route of any method.
 */
export function restRoutes(safe: string): RestRoute[] {
  const out: RestRoute[] = [];
  const constants = phpConstants(safe);
  const given = phpValues(safe);
  for (const { line, index, values, ...written } of restEndpoints(safe, given)) {
    const namespace = pathText(written.namespace, constants, given, index, unknownNamespace);
    const route = pathText(written.route, constants, given, index, unknownSegment);
    if (!namespace || !route) continue;
    const path = ['/wp-json', namespace, route.replace(/\(\?P<(\w+)>(?:[^()]|\([^()]*\))*\)/g, ':$1')]
      .map((part) => part.replace(/^\/+|\/+$/g, ''))
      .filter(Boolean)
      .join('/');
    if (!values) {
      out.push({ line, index, method: 'ANY', path: `/${path}`, callbacks: [] });
      continue;
    }
    const asked = values.get('methods') ?? 'GET';
    const constant = /WP_REST_Server::(\w+)/.exec(asked)?.[1];
    const methods = constant ? METHODS[constant] ?? 'GET' : asked;
    const callbacks = ['callback', 'permission_callback'].flatMap((k) => values.get(k) ?? []);
    for (const method of methods.toUpperCase().match(/\b(?:GET|POST|PUT|PATCH|DELETE)\b/g) ?? []) {
      out.push({ line, index, method, path: `/${path}`, callbacks, callback: values.get('callback'), permission: values.get('permission_callback') });
    }
  }
  return out;
}

/** A function written where a callback goes: `function ($x) use ($y) {…}`, `static fn () => …`. */
const CLOSURE = /^(?:static\s+)?(?:function\s*&?\s*\(|fn\s*&?\s*\()/;
const CLOSURE_PREFIX = 'function:wp-closure:';

/** The id of the node of the closure `written` as an argument of the call at `from`; null when it is no closure. */
export function closureNodeId(filePath: string, safe: string, written: string | undefined, from: number): string | null {
  if (!written || !CLOSURE.test(written)) return null;
  const { line, column } = placeAt(safe, safe.indexOf(written, from));
  return `${CLOSURE_PREFIX}${filePath}:${line}:${column}`;
}

/**
 * One function node per closure registered on a hook or answering a REST route,
 * named after it. What the closure calls is its own (see `closures` on the
 * extraction result), so a flow goes on into it as into a named callback.
 */
function closureNodes(filePath: string, safe: string, routes: readonly RestRoute[], now: number): Node[] {
  const nodes = new Map<string, Node>();
  const add = (written: string | undefined, from: number, of: string): void => {
    const id = closureNodeId(filePath, safe, written, from);
    if (!id || nodes.has(id)) return;
    const start = safe.indexOf(written!, from);
    const [first, last] = [placeAt(safe, start), placeAt(safe, start + written!.length)];
    nodes.set(id, {
      id,
      kind: 'function',
      name: `{closure:${of}}`,
      qualifiedName: `${filePath}::{closure:${of}}`,
      signature: /^[^{=]*/.exec(written!)![0].replace(/\s+/g, ' ').trim(),
      filePath,
      startLine: first.line,
      endLine: last.line,
      startColumn: first.column,
      endColumn: last.column,
      language: 'php',
      updatedAt: now,
    });
  };
  const constants = phpConstants(safe);
  for (const m of codeCalls(safe, REGISTER)) {
    const args = argumentsAt(safe, m.index! + m[0].length - 1);
    const hook = args && CLOSURE.test(args[1] ?? '') ? phpString(args[0], constants) : null;
    if (hook) add(args![1], m.index!, hook);
  }
  // A closure answering several methods is one function, named after the first.
  for (const route of routes) {
    if (route.callback) add(route.callback, route.index, `${route.method} ${route.path}`);
  }
  return [...nodes.values()];
}

export type DataAccess = 'creates' | 'defines' | 'reads' | 'writes';

export interface DataUse {
  line: number;
  /** `option`, `post meta`, `site transient`, …, `database table`, or `control <class>`. */
  store: string;
  key: string;
  access: DataAccess;
}

const DATA_CALL = /(?<![\w$>:]|function\s)(get|add|update|set|delete)_(site_)?(option|transient|post_meta|user_meta|term_meta)\s*\(/g;

/**
 * Every option, meta and transient call in `safe` that names its key literally
 * or by a constant of the file.
 */
export function dataUses(safe: string): DataUse[] {
  const out: DataUse[] = [];
  const lineOf = makeLineAt(safe, 1);
  const constants = phpConstants(safe);
  for (const m of safe.matchAll(DATA_CALL)) {
    const [call, verb, site, subject] = m;
    const args = argumentsAt(safe, m.index + call.length - 1);
    const key = phpString(args?.[subject!.endsWith('_meta') ? 1 : 0], constants);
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

/** The store of a database table's node. */
export const TABLE_STORE = 'database table';
const WPDB = String.raw`\$(?:this->)?wpdb`;
const PREFIX = String.raw`${WPDB}->(?:base_)?prefix`;
/** A helper that puts the project's prefix before the name it is given: `self::t('orders')`. */
const NAMED_TABLE = String.raw`(?:\$this->|\\?\w+::)\w+\(\s*['"]\w+['"]\s*\)`;
/** A variable, property or helper that holds a table's name. */
const HOLDER = String.raw`${NAMED_TABLE}|\$\w+(?:->\w+)?(?:\(\))?|(?:self|static)::\$?\w+(?:\(\))?`;
const TABLE_SCAN = new RegExp([
  String.raw`\bfunction\s+&?(?<fn>\w+)\s*\(`,
  String.raw`(?<holder>${HOLDER})(?:\[\])?\s*\.?=(?![=>])\s*(?=(?<value>[^;]{0,2000}))`,
  String.raw`${WPDB}->(?<op>insert|replace|update|delete|query|get_results|get_row|get_var|get_col)\s*\(`,
  // SQL handed to the project's own method (`Store::rows("SELECT …")`), which runs it.
  String.raw`(?:(?<!\w)\\?[A-Za-z_]\w*::|(?<!wpdb)->)(?<own>\w+)\s*\(\s*(?=["']\s*(?:SELECT|INSERT|UPDATE|DELETE|REPLACE|TRUNCATE|ALTER|DROP)\b|${WPDB}->prepare\s*\(|\$\w+\s*[,)])`,
  String.raw`\b(?<create>CREATE\s+TABLE)\b`,
].join('|'), 'g');
const RETURNS_TABLE = new RegExp(String.raw`\bfunction\s+(\w+)\s*\(\s*\)[^{;]*\{[^{}]*?\breturn\s+(${PREFIX}\s*\.[^;]{1,80}|"\{${PREFIX}\}\w+")\s*;`, 'g');
const SQL_TABLE = /\b(INSERT\s+(?:IGNORE\s+)?INTO|REPLACE\s+INTO|UPDATE|DELETE\s+FROM|TRUNCATE(?:\s+TABLE)?|CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?|ALTER\s+TABLE|DROP\s+TABLE(?:\s+IF\s+EXISTS)?|FROM|JOIN)\s+(?=(\S.{0,120}))/gis;
/** What a file must contain to be worth reading for tables. */
export const TABLE_HINT = /wpdb|(?:::|->)\w+\s*\(\s*["']\s*(?:SELECT|INSERT|UPDATE|DELETE|REPLACE|TRUNCATE)\b/;
/** What `$wpdb->x` holds besides a core table's name. */
const NOT_A_TABLE = new Set(['prefix', 'base_prefix', 'insert_id', 'last_error', 'last_query', 'last_result', 'num_rows', 'rows_affected', 'blogid', 'charset', 'collate']);

/**
 * Every use of a database table in `safe`: `$wpdb`'s own calls and the SQL they
 * are given. A table is named by the prefix and a string, by one of core's
 * (`$wpdb->posts`), or by a variable, property or method holding one of those.
 */
export function tableUses(safe: string): DataUse[] {
  if (!TABLE_HINT.test(safe)) return [];
  const out: DataUse[] = [];
  const lineOf = makeLineAt(safe, 1);
  const constants = phpConstants(safe);
  /** Names held for the whole file, and those of the function being read; SQL text is held as written. */
  const kept = new Map<string, string>();
  let locals = new Map<string, string>();

  const tableOf = (written: string): string | null => {
    const text = written.trim();
    const joined = new RegExp(`^${PREFIX}\\s*\\.\\s*([^;]+)$`).exec(text);
    if (joined) return phpString(joined[1]!.trim(), constants);
    const inside = new RegExp(`^["'\`]?\\{?${PREFIX}\\}?(\\w+)["'\`]?$`).exec(text);
    if (inside) return inside[1]!;
    const core = new RegExp(`^["'\`]?\\{?${WPDB}->(\\w+)\\}?["'\`]?$`).exec(text);
    if (core) return NOT_A_TABLE.has(core[1]!) ? null : core[1]!;
    // Only a table's name is written where one goes, so the helper need not be read.
    // shortcut: the node has the name as given (`orders`), not with the helper's own prefix.
    const helped = new RegExp(`^["'\`]?\\{?${NAMED_TABLE}\\}?["'\`]?$`).test(text) ? /['"](\w+)['"]\s*\)/.exec(text)?.[1] : null;
    if (helped) return helped;
    const held = /^["'`]?\{?([$\w>:()-]+?)\}?["'`]?$/.exec(text)?.[1]?.replace(/^static::/, 'self::').replace(/^\$this->(\w+\(\))$/, 'self::$1');
    const value = held && (locals.get(held) ?? kept.get(held));
    return value && /^\w+$/.test(value) ? value : null;
  };
  /** The tables a SQL text names, with what it does to each. */
  const inSql = (sql: string): Array<{ key: string; access: DataAccess }> =>
    [...sql.matchAll(SQL_TABLE)].flatMap((m) => {
      const rest = m[2]!;
      const named =
        new RegExp(`^["']\\s*\\.\\s*(${PREFIX}\\s*\\.\\s*["']\\w+|${WPDB}->\\w+|${HOLDER})`).exec(rest)?.[1]?.replace(/(["'])(\w+)$/, '$1$2$1')
        ?? new RegExp(`^\`?(\\{?${PREFIX}\\}?\\w+|\\{?${WPDB}->\\w+\\}?|\\{?(?:${HOLDER})\\}?)`).exec(rest)?.[1];
      const key = named ? tableOf(named) : null;
      return key ? [{ key, access: /^(?:FROM|JOIN)/i.test(m[1]!) ? 'reads' : /^CREATE/i.test(m[1]!) ? 'creates' : 'writes' }] : [];
    });

  for (const m of safe.matchAll(RETURNS_TABLE)) {
    const table = tableOf(m[2]!);
    if (table) kept.set(`self::${m[1]}()`, table);
  }
  for (const m of safe.matchAll(TABLE_SCAN)) {
    const { fn, holder, value, op, create } = m.groups!;
    if (fn) locals = new Map();
    else if (holder) {
      const held = tableOf(value!) ?? (/\b(?:SELECT|INSERT|UPDATE|DELETE|REPLACE)\b/i.test(value!) ? value! : '');
      (/->|::/.test(holder) ? kept : locals).set(holder.replace(/^static::/, 'self::'), held);
    } else {
      const add = (key: string, access: DataAccess): void => {
        const line = lineOf(m.index);
        const last = out[out.length - 1];
        // `$wpdb->query( Store::ready("DELETE …") )` is one use.
        if (last?.line !== line || last.key !== key || last.access !== access) out.push({ line, store: TABLE_STORE, key, access });
      };
      if (create) {
        const made = inSql(safe.slice(m.index, m.index + 200))[0];
        if (made?.access === 'creates') add(made.key, 'creates');
        continue;
      }
      const first = argumentsAt(safe, safe.lastIndexOf('(', m.index + m[0].length - 1))?.[0] ?? '';
      if (op && /^(?:insert|replace|update|delete)$/.test(op!)) {
        const key = tableOf(first) ?? (/^['"]\w+['"]$/.test(first) ? quoted(first) : null);
        if (key) add(key, 'writes');
        continue;
      }
      const sql = /^\$\w+(?:->\w+)?$/.test(first) ? locals.get(first) ?? kept.get(first) ?? '' : first;
      const seen = new Set<string>();
      for (const { key, access } of inSql(sql)) {
        // CREATE TABLE is read where it is written.
        if (access === 'creates' || seen.has(key)) continue;
        seen.add(key);
        add(key, access);
      }
    }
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
export const DATA_NODE_PREFIX = 'constant:wp-data:';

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
  const constants = phpConstants(safe);
  return codeCalls(safe, CRON).flatMap((m) => {
    const [position, access] = CRON_CALLS[m[0].replace(/\s*\($/, '')]!;
    const hook = phpString(argumentsAt(safe, m.index! + m[0].length - 1)?.[position], constants);
    return hook ? [{ index: m.index!, hook, access }] : [];
  });
}

const HOOK_HINT = /add_action|add_filter|do_action|apply_filters|wp_(?:un)?schedule|_scheduled/;

/** One node per database table, wherever it is used. */
export const tableNodeId = (name: string): string => `${DATA_NODE_PREFIX}table:${name}`;

/** Under `DATA_NODE_PREFIX`, so name matching never lands on a hook either. */
export const hookNodeId = (name: string): string => `${DATA_NODE_PREFIX}hook:${name}`;

/**
 * One node per literal hook name, in the first file that fires or schedules it,
 * else the first that registers on it, else the first that only names it; a test
 * file's line only when no other has one. A hook sharing its name with a function
 * (core's `init`) has its own node beside it, and no edge reaches the function.
 *
 * And one per database table, where it is created, else where it is first used.
 */
function sharedNodes(context: ResolutionContext): Node[] {
  type Place = { file: string; line: number };
  const tier = () => ({ fired: new Map<string, Place>(), registered: new Map<string, Place>(), named: new Map<string, Place>() });
  const own = tier();
  const tests = tier();
  const tables = new Map<string, Place & { rank: number }>();
  for (const file of [...context.getAllFiles()].sort()) {
    const content = PHP_FILE.test(file) ? context.readFile(file) : null;
    if (!content || !(HOOK_HINT.test(content) || TABLE_HINT.test(content))) continue;
    const safe = stripCommentsForRegex(content, 'php');
    const lineOf = makeLineAt(safe, 1);
    for (const { line, key, access } of tableUses(safe)) {
      const rank = (access === 'creates' ? 0 : 1) + (isTestPath(file) ? 2 : 0);
      if (rank < (tables.get(key)?.rank ?? Infinity)) tables.set(key, { file, line, rank });
    }
    const constants = phpConstants(safe);
    const { fired, registered, named } = isTestPath(file) ? tests : own;
    for (const [calls, found] of [[DISPATCH, fired], [REGISTER, registered]] as const) {
      for (const m of codeCalls(safe, calls)) {
        const name = phpString(argumentsAt(safe, m.index! + m[0].length - 1)?.[0], constants);
        if (name && !found.has(name)) found.set(name, { file, line: lineOf(m.index!) });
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
  const now = Date.now();
  const node = (name: string, { file, line }: Place, id: string, what: string, signature: string): Node => ({
    id,
    kind: 'constant',
    name,
    qualifiedName: `${file}::${what}:${name}`,
    signature,
    filePath: file,
    startLine: line,
    endLine: line,
    startColumn: 0,
    endColumn: 0,
    language: 'php',
    updatedAt: now,
  });
  return [
    ...[...places].map(([name, place]) => node(name, place, hookNodeId(name), 'hook', `WordPress hook '${name}'`)),
    ...[...tables].map(([name, place]) => node(name, place, tableNodeId(name), 'table', `Database table '${name}'`)),
  ];
}

/** Reads `Class::NAME` from the file the project defines the class in, each file once. */
export function classConstants(context: ResolutionContext): (name: string) => string | undefined {
  const files = new Map<string, ReadonlyMap<string, string>>();
  const standsIn = standInFiles((file) => context.getNodesInFile(file));
  return (name) => {
    const values = new Set<string>();
    for (const type of context.getNodesByName(name.split('::')[0]!.split('\\').pop()!)) {
      if (type.language !== 'php' || !/^(?:class|interface|trait|enum)$/.test(type.kind) || standsIn(type.filePath)) continue;
      if (!files.has(type.filePath)) {
        files.set(type.filePath, phpConstants(stripCommentsForRegex(context.readFile(type.filePath) ?? '', 'php')));
      }
      const value = files.get(type.filePath)!.get(name.replace(/^.*\\/, ''));
      if (value !== undefined) values.add(value);
    }
    return values.size === 1 ? [...values][0] : undefined;
  };
}

/** `path` with each `{Class::NAME}` some file defines filled in. */
const finishPath = (path: string, constant: (name: string) => string | undefined): string =>
  path.replace(/\{([\w\\]+::\w+)\}/g, (whole, name: string) => constant(name)?.replace(/^\/+|\/+$/g, '') ?? whole);

/** The path under the site a script is handed as `key`: `'restUrl' => rest_url(Shop_Api::NS)`. */
export function restUrlKeys(context: ResolutionContext): Map<string, string> {
  const out = new Map<string, string>();
  const twice = new Set<string>();
  let constant: ((name: string) => string | undefined) | null = null;
  for (const file of context.getAllFiles()) {
    if (!PHP_FILE.test(file)) continue;
    const content = context.readFile(file);
    if (!content?.includes('rest_url')) continue;
    const safe = stripCommentsForRegex(content, 'php');
    let read: [ReadonlyMap<string, string>, PhpValues] | null = null;
    for (const m of safe.matchAll(/['"](\w+)['"]\s*=>\s*(?:\w+\s*\(\s*)*?(get_)?rest_url\s*\(/g)) {
      const written = argumentsAt(safe, m.index + m[0].length - 1)?.[m[2] ? 1 : 0] ?? "''";
      read ??= [phpConstants(safe), phpValues(safe)];
      const path = finishPath(pathText(written, ...read, m.index, unknownNamespace), (constant ??= classConstants(context)));
      const key = m[1]!;
      const base = `/wp-json/${path.replace(/^\/+/, '')}`;
      if (path.includes('{') || (out.has(key) && out.get(key)!.replace(/\/$/, '') !== base.replace(/\/$/, ''))) twice.add(key);
      out.set(key, base);
    }
  }
  for (const key of twice) out.delete(key);
  return out;
}

export const wordpressResolver: FrameworkResolver = {
  name: 'wordpress',
  languages: ['php'],

  detect(context) {
    return context.getAllFiles().some((f) => {
      const content = f.endsWith('.php') ? context.readFile(f) : null;
      return !!content && (content.includes('register_rest_route') || HOOK_HINT.test(content) || /\b(?:get|update)_(?:option|transient|post_meta|user_meta|term_meta)\s*\(|\$wpdb->|\$this\s*->\s*add_(?:responsive_)?control\s*\(/.test(content));
    });
  },

  resolve: () => null,

  /**
   * `register_rest_route(Shop_Api::NS, '/items', …)`: the constant is another
   * file's, so the route is named here. `qualifiedName` keeps what its own file
   * says, so a second run, or one after the constant changed, starts from it.
   */
  postExtract(context) {
    const constant = classConstants(context);
    const changed: Node[] = [];
    for (const node of context.getNodesByKind('route')) {
      const written = node.language === 'php' ? node.qualifiedName.split('::').slice(1).join('::') : '';
      if (!written.includes(':/wp-json/{')) continue;
      const name = finishPath(written.replace(':', ' '), constant);
      if (name !== node.name) changed.push({ ...node, name });
    }
    return changed;
  },

  crossFileNodes: (context) => ({
    nodes: sharedNodes(context),
    references: [],
    kind: 'constant',
    owns: (node) => node.id.startsWith(hookNodeId('')) || node.id.startsWith(tableNodeId('')),
  }),

  extract(filePath, content) {
    const rest = content.includes('register_rest_route');
    const hooks = /add_(?:action|filter)\b/.test(content);
    if (!rest && !hooks && !DATA_HINT.test(content)) return { nodes: [], references: [] };
    const now = Date.now();
    const safe = stripCommentsForRegex(content, 'php');
    const routes = rest ? restRoutes(safe) : [];
    const nodes = routes.map(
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
    const closures = closureNodes(filePath, safe, routes, now);
    return { nodes: nodes.concat(dataNodes(filePath, safe, now)), references: [], closures };
  },
};
