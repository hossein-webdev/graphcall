/**
 * Keys a Laravel app reads and writes by name: `config('a.b')`, `env('X')`,
 * `Cache::remember('k', …)`, and the methods `graphcall.json` `keyMethods`
 * names (`SettingsService::get`). One node per file and key, which the
 * WordPress data-key pass links its readers and writers to.
 *
 * SECURITY (#383): only the key is read. A default or a written value is a
 * secret as often as not, and `isConfigLeafNode` keeps these nodes' source
 * lines out of every answer.
 */
import type { Node } from '../../types';
import type { FrameworkResolver, ResolutionContext } from '../types';
import { loadKeyMethods, type KeyMethod } from '../../project-config';
import { APP_KEY_PREFIX } from '../../utils';
import { stripCommentsForRegex } from '../strip-comments';
import { argumentsAt } from '../call-arguments';
import { makeLineAt } from '../synth-utils';
import { laravelResolver } from './laravel';
import { elements, quoted, type DataAccess, type DataUse } from './wordpress';

const READ: DataAccess[] = ['reads'];
const WRITE: DataAccess[] = ['writes'];
const BOTH: DataAccess[] = ['reads', 'writes'];
const verbs = (access: DataAccess[], names: string): Array<[string, DataAccess[]]> => names.split(' ').map((n) => [n, access]);
const VERBS: Record<string, Map<string, DataAccess[]>> = {
  config: new Map([...verbs(READ, 'get has string integer float boolean array'), ...verbs(WRITE, 'set push prepend')]),
  cache: new Map([
    ...verbs(READ, 'get has missing'),
    ...verbs(WRITE, 'put set add forever forget delete increment decrement'),
    ...verbs(BOTH, 'remember rememberForever sear pull flexible'),
  ]),
};

const HELPER = /(?<![\w$>:]|function\s)(config|env)\s*\(/g;
const HELPER_CHAIN = /(?<![\w$>:])(config|cache)\s*\(\s*\)\s*->\s*(\w+)\s*\(/g;
const FACADE = /(?<![\w$])(Config|Cache)\s*::\s*(?:(?:store|tags|driver)\s*\([^()]*\)\s*->\s*)?(\w+)\s*\(/g;

/** Where the call spells its class: `X::get(`, `app(X::class)->get(`. */
function namedCall({ cls, method }: KeyMethod): RegExp {
  return new RegExp(
    cls
      ? String.raw`(?<![\w$])(?:${cls}\s*::\s*|(?:app|resolve)\s*\(\s*\\?(?:\w+\\)*${cls}::class\s*\)\s*->\s*)${method}\s*\(`
      : String.raw`(?<![\w$>:]|function\s)${method}\s*\(`,
    'g'
  );
}

const NOT_A_TYPE = String.raw`(?!(?:return|echo|print|clone|throw|include|require|and|or|xor|new|instanceof|global|static|else|case)\b)`;
const classIs = (written: string | undefined, cls: string): boolean =>
  (written ?? '').replace(/^\?/, '').split('|').some((t) => t.split('\\').pop() === cls);

/**
 * Calls of `method` on a variable or property this file shows to be a `cls`:
 * a typed parameter or property, `new X`, `app(X::class)`, or a property set
 * from one of those. Returns each match's index and its `(`.
 */
function typedCalls(safe: string, cls: string, method: string): Array<{ index: number; open: number }> {
  if (!safe.includes(cls)) return [];
  const functions = [...safe.matchAll(/\bfunction\s+&?\s*\w+\s*\(/g)].map((m) => m.index);
  // Each table is read in one pass over the file, for every name at once.
  const bindings = new Map<string, Array<{ index: number; is: boolean }>>();
  const BINDING = new RegExp(
    String.raw`(?:(?<![\w\\$])${NOT_A_TYPE}(\??[A-Za-z_\\][\w\\|]*)\s+&?(?:\.\.\.)?)?(?<!::)\$(\w+)\b(\s*=(?![=>])\s*(?:new\s+([\w\\]+)|(?:app|resolve)\s*\(\s*([\w\\]+)::class)?)?`,
    'g'
  );
  for (const m of safe.matchAll(BINDING)) {
    if (!m[1] && !m[3]) continue;
    const list = bindings.get(m[2]!) ?? [];
    list.push({ index: m.index, is: classIs(m[1] ?? m[4] ?? m[5], cls) });
    bindings.set(m[2]!, list);
  }
  /** Whether `$name` is a `cls` at `at`, by its last declaration or assignment in that function. */
  const isAt = (name: string, at: number): boolean => {
    const from = lastBefore(functions, at, (i) => i) ?? 0;
    const last = lastBefore(bindings.get(name) ?? [], at, (b) => b.index);
    return !!last && last.index >= from && last.is;
  };
  // A declared type settles a property; else every `$this->name = …` must.
  const DECLARED = /\b(?:private|protected|public|readonly|var)\s+(?:(?:static|readonly)\s+)*(\??[\w\\|]+)\s+&?\$(\w+)\b/g;
  const SET = /\$this\s*->\s*(\w+)\s*=(?![=>])\s*(?:\$(\w+)\s*;|new\s+([\w\\]+)|(?:app|resolve)\s*\(\s*([\w\\]+)::class)/g;
  const properties = new Map<string, boolean>();
  for (const m of safe.matchAll(SET)) {
    const is = m[2] ? isAt(m[2], m.index) : classIs(m[3] ?? m[4], cls);
    properties.set(m[1]!, is && (properties.get(m[1]!) ?? true));
  }
  const declared = new Map<string, boolean>();
  for (const m of safe.matchAll(DECLARED)) declared.set(m[2]!, classIs(m[1], cls) && (declared.get(m[2]!) ?? true));
  const isProperty = (name: string): boolean => declared.get(name) ?? properties.get(name) ?? false;
  const call = new RegExp(String.raw`(?:\$this\s*->\s*(\w+)|\$(\w+))\s*\??->\s*${method}\s*\(`, 'g');
  return [...safe.matchAll(call)]
    .filter((m) => (m[1] ? isProperty(m[1]) : m[2] !== 'this' && isAt(m[2]!, m.index)))
    .map((m) => ({ index: m.index, open: m.index + m[0].length - 1 }));
}

/** The last item of an ascending list that is before `at`. */
function lastBefore<T>(list: readonly T[], at: number, indexOf: (item: T) => number): T | undefined {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (indexOf(list[mid]!) < at) lo = mid + 1;
    else hi = mid;
  }
  return list[lo - 1];
}

/** What a file must contain to be worth reading for keys. */
function mentionsKeys(content: string, methods: readonly KeyMethod[]): boolean {
  return /\b(?:config|env|cache)\s*\(|\b(?:Config|Cache)\s*::/.test(content) || methods.some((m) => content.includes(m.method));
}

/** Every key `content` names literally, with what is done to it. */
export function appKeyUses(content: string, methods: readonly KeyMethod[]): DataUse[] {
  if (!mentionsKeys(content, methods)) return [];
  const safe = stripCommentsForRegex(content, 'php');
  const lineOf = makeLineAt(safe, 1);
  const out: DataUse[] = [];
  const add = (index: number, open: number, store: string, access: DataAccess[]): void => {
    const first = argumentsAt(safe, open)?.[0];
    // `config(['a.b' => x])`, `Config::set([…])`: the array's keys are what is written.
    const written = access.includes('writes') ? elements(first ?? '') : null;
    const keys = written ? written.map((item) => quoted(/^('[^']*'|"[^"]*")\s*=>/.exec(item)?.[1])) : [quoted(first)];
    for (const key of keys) {
      if (key) for (const a of access) out.push({ line: lineOf(index), store, key, access: a });
    }
  };
  const openOf = (m: RegExpMatchArray): number => m.index! + m[0].length - 1;

  for (const m of safe.matchAll(HELPER)) {
    const open = openOf(m);
    const store = m[1]!;
    const array = store === 'config' && /^\s*(?:\[|array\s*\()/.test(safe.slice(open + 1, open + 40));
    add(m.index, open, store, array ? WRITE : READ);
  }
  for (const re of [HELPER_CHAIN, FACADE]) {
    for (const m of safe.matchAll(re)) {
      const store = m[1]!.toLowerCase();
      const access = VERBS[store]!.get(m[2]!);
      if (access) add(m.index, openOf(m), store, access);
    }
  }
  for (const method of methods) {
    for (const m of safe.matchAll(namedCall(method))) add(m.index, openOf(m), method.cls ?? method.method, [method.access]);
    if (method.cls) for (const { index, open } of typedCalls(safe, method.cls, method.method)) add(index, open, method.cls, [method.access]);
  }
  return out;
}

export const appKeyId = (filePath: string, store: string, key: string): string => `${APP_KEY_PREFIX}${filePath}:${store}:${key}`;

const LABELS: Record<string, string> = { config: 'Config key', env: 'Env variable', cache: 'Cache key' };

function keyNodes(context: ResolutionContext): Node[] {
  const methods = loadKeyMethods(context.getProjectRoot());
  const nodes = new Map<string, Node>();
  const now = Date.now();
  for (const filePath of context.getAllFiles()) {
    if (!filePath.endsWith('.php')) continue;
    const content = context.readFile(filePath);
    if (!content) continue;
    for (const { line, store, key } of appKeyUses(content, methods)) {
      const id = appKeyId(filePath, store, key);
      if (nodes.has(id)) continue;
      nodes.set(id, {
        id,
        kind: 'constant',
        name: key,
        qualifiedName: `${filePath}::${store}:${key}`,
        signature: LABELS[store] ? `${LABELS[store]} '${key}'` : `Key '${key}' of ${store}`,
        filePath,
        startLine: line,
        endLine: line,
        startColumn: 0,
        endColumn: 0,
        language: 'php',
        updatedAt: now,
      });
    }
  }
  return [...nodes.values()];
}

/** One node per table a migration creates, wherever it is used. */
export const appTableId = (name: string): string => `${APP_KEY_PREFIX}table:${name}`;

export interface TableUse { index: number; table: string; access: 'creates' | 'changes' | 'uses' | 'is the model of' }

const TABLE_CALL = /\b(Schema|DB)::(?:connection\s*\([^()]*\)\s*->\s*)?(create|table|drop|dropIfExists|rename)\s*\(\s*(['"])([\w.]+)\3/g;
const MODEL_CLASS = /\bclass\s+(\w+)\s+extends\s+\\?[\w\\]*(?:Model|Authenticatable|Pivot)\b/g;

/** `OrderLine` → `order_lines`, as Eloquent names a model's table when the model does not. */
function modelTable(name: string): string {
  const snake = name.replace(/(?<=[a-z\d])(?=[A-Z])/g, '_').toLowerCase();
  if (/[^aeiou]y$/.test(snake)) return `${snake.slice(0, -1)}ies`;
  return /(?:s|x|z|ch|sh)$/.test(snake) ? `${snake}es` : `${snake}s`;
}

/** The tables comment-stripped `safe` creates, changes or queries by name, and those its models stand for. */
export function appTableUses(safe: string): TableUse[] {
  const out: TableUse[] = [];
  for (const m of safe.matchAll(TABLE_CALL)) {
    const access = m[1] === 'DB' ? 'uses' : m[2] === 'create' ? 'creates' : 'changes';
    if (m[1] === 'Schema' || m[2] === 'table') out.push({ index: m.index, table: m[4]!, access });
  }
  const models = [...safe.matchAll(MODEL_CLASS)];
  models.forEach((m, i) => {
    const body = safe.slice(m.index, models[i + 1]?.index);
    const named = /\bprotected\s+(?:\?string\s+)?\$table\s*=\s*(['"])([\w.]+)\1/.exec(body)?.[2];
    out.push({ index: m.index, table: named ?? modelTable(m[1]!), access: 'is the model of' });
  });
  return out;
}

/** What a file must contain to be worth reading for tables. */
export const TABLE_HINT = /\bSchema::|\bDB::|\bextends\s+\\?[\w\\]*(?:Model|Authenticatable|Pivot)\b/;

function tableNodes(context: ResolutionContext): Node[] {
  const nodes = new Map<string, Node>();
  const now = Date.now();
  for (const filePath of [...context.getAllFiles()].sort()) {
    const content = filePath.endsWith('.php') ? context.readFile(filePath) : null;
    if (!content?.includes('Schema::')) continue;
    const safe = stripCommentsForRegex(content, 'php');
    const lineOf = makeLineAt(safe, 1);
    for (const { index, table, access } of appTableUses(safe)) {
      const id = appTableId(table);
      if (access !== 'creates' || nodes.has(id)) continue;
      const line = lineOf(index);
      nodes.set(id, {
        id, kind: 'constant', name: table, qualifiedName: `${filePath}::table:${table}`, signature: `Database table '${table}'`,
        filePath, startLine: line, endLine: line, startColumn: 0, endColumn: 0, language: 'php', updatedAt: now,
      });
    }
  }
  return [...nodes.values()];
}

export const laravelKeysResolver: FrameworkResolver = {
  name: 'laravel-keys',
  languages: ['php'],

  detect(context) {
    return loadKeyMethods(context.getProjectRoot()).length > 0 || laravelResolver.detect(context);
  },

  resolve: () => null,

  crossFileNodes(context) {
    return {
      kind: 'constant',
      nodes: [...keyNodes(context), ...tableNodes(context)],
      references: [],
      owns: (node) => node.id.startsWith(APP_KEY_PREFIX),
    };
  },
};
