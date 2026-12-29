/**
 * WordPress Framework Resolver
 *
 * `register_rest_route('ns/v1', '/items/(?P<id>\d+)', […])` → a route node per
 * method, `GET /wp-json/ns/v1/items/:id`. The synthesizer
 * (`wordpress-synthesizer.ts`) links each to its callbacks, and the cross-tier
 * pass links a script's request to the route.
 */

import type { Node } from '../../types';
import type { FrameworkResolver } from '../types';
import { stripCommentsForRegex } from '../strip-comments';
import { argumentsAt } from '../tier-synthesizer';
import { makeLineAt } from '../synth-utils';
import { scanCall } from './express';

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
function elements(text: string): string[] | null {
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
const quoted = (arg: string | undefined): string | null => {
  const m = /^(?:'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\$]|\$(?![\w{]))*)")$/.exec(arg ?? '');
  return m ? (m[1] ?? m[2]!) : null;
};

/**
 * Every endpoint `safe` (comment-stripped PHP) registers.
 * shortcut: the namespace and route must be literals; a `self::NS` constant or
 * `$this->namespace` property names no route until one is read.
 */
export function restRoutes(safe: string): RestRoute[] {
  const out: RestRoute[] = [];
  const lineOf = makeLineAt(safe, 1);
  for (const m of safe.matchAll(/(?<![\w$>:]|function\s)register_rest_route\s*\(/g)) {
    const args = argumentsAt(safe, m.index + m[0].length - 1);
    const namespace = quoted(args?.[0]);
    const route = quoted(args?.[1]);
    const options = args?.[2] ? elements(args[2]) : null;
    if (!namespace || route === null || !options) continue;
    const path = ['/wp-json', namespace, route.replace(/\(\?P<(\w+)>(?:[^()]|\([^()]*\))*\)/g, ':$1')]
      .map((part) => part.replace(/^\/+|\/+$/g, ''))
      .filter(Boolean)
      .join('/');
    // One endpoint, or a list of them beside keys such as `schema`.
    const endpoints = options.filter((o) => /^(?:\[|array\s*\()/.test(o));
    for (const endpoint of endpoints.length ? endpoints.map((e) => elements(e) ?? []) : [options]) {
      const values = new Map<string, string>();
      for (const item of endpoint) {
        const pair = /^['"](\w+)['"]\s*=>\s*([\s\S]+)$/.exec(item);
        if (pair) values.set(pair[1]!, pair[2]!);
      }
      if (!values.has('callback')) continue;
      const written = values.get('methods') ?? 'GET';
      const constant = /WP_REST_Server::(\w+)/.exec(written)?.[1];
      const methods = constant ? METHODS[constant] ?? 'GET' : written;
      const callbacks = ['callback', 'permission_callback'].flatMap((k) => values.get(k) ?? []);
      for (const method of methods.toUpperCase().match(/\b(?:GET|POST|PUT|PATCH|DELETE)\b/g) ?? []) {
        out.push({ line: lineOf(m.index), method, path: `/${path}`, callbacks });
      }
    }
  }
  return out;
}

export const wordpressResolver: FrameworkResolver = {
  name: 'wordpress',
  languages: ['php'],

  detect(context) {
    return context.getAllFiles().some((f) => f.endsWith('.php') && !!context.readFile(f)?.includes('register_rest_route'));
  },

  resolve: () => null,

  extract(filePath, content) {
    if (!content.includes('register_rest_route')) return { nodes: [], references: [] };
    const now = Date.now();
    const nodes = restRoutes(stripCommentsForRegex(content, 'php')).map(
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
    return { nodes, references: [] };
  },
};
