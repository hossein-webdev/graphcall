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
import { argumentsAt } from '../tier-synthesizer';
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
  const bindings = new Map<string, Array<{ index: number; is: boolean }>>();
  /** Whether `$name` is a `cls` at `at`, by its last declaration or assignment in that function. */
  const isAt = (name: string, at: number): boolean => {
    let list = bindings.get(name);
    if (!list) {
      list = [];
      const re = new RegExp(
        String.raw`(?:(?<![\w\\$])${NOT_A_TYPE}(\??[A-Za-z_\\][\w\\|]*)\s+&?(?:\.\.\.)?)?(?<!::)\$${name}\b(\s*=(?![=>])\s*(?:new\s+([\w\\]+)|(?:app|resolve)\s*\(\s*([\w\\]+)::class)?)?`,
        'g'
      );
      for (const m of safe.matchAll(re)) {
        if (m[1]) list.push({ index: m.index, is: classIs(m[1], cls) });
        else if (m[2]) list.push({ index: m.index, is: classIs(m[3] ?? m[4], cls) });
      }
      bindings.set(name, list);
    }
    const from = lastBefore(functions, at, (i) => i) ?? 0;
    const last = lastBefore(list, at, (b) => b.index);
    return !!last && last.index >= from && last.is;
  };
  const properties = new Map<string, boolean>();
  const isProperty = (name: string): boolean => {
    let is = properties.get(name);
    if (is === undefined) {
      const declared = new RegExp(String.raw`\b(?:private|protected|public|readonly|var)\s+(?:(?:static|readonly)\s+)*(\??[\w\\|]+)\s+&?\$${name}\b`, 'g');
      const types = [...safe.matchAll(declared)].map((m) => classIs(m[1], cls));
      if (types.length) is = types.every(Boolean);
      else {
        const set = new RegExp(String.raw`\$this\s*->\s*${name}\s*=(?![=>])\s*(?:\$(\w+)\s*;|new\s+([\w\\]+)|(?:app|resolve)\s*\(\s*([\w\\]+)::class)`, 'g');
        const values = [...safe.matchAll(set)].map((m) => (m[1] ? isAt(m[1], m.index) : classIs(m[2] ?? m[3], cls)));
        is = values.length > 0 && values.every(Boolean);
      }
      properties.set(name, is);
    }
    return is;
  };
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
      nodes: keyNodes(context),
      references: [],
      owns: (node) => node.id.startsWith(APP_KEY_PREFIX),
    };
  },
};
