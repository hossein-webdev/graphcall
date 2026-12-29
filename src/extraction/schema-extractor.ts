import * as path from 'path';
import { Edge, ExtractionResult, Language, Node, NodeKind, UnresolvedReference } from '../types';
import { generateNodeId } from './tree-sitter-helpers';
import { isJavaScriptBlock } from './sfc-script';

/** Spaces for everything but the line breaks, so what is kept stays at its line and column. */
const blank = (text: string): string => text.replace(/[^\r\n]/g, ' ');

/** `onclick="save(1)"`: the script of an event attribute. */
const HANDLER = /(\son[a-z]+\s*=\s*)("[^"]*"|'[^']*')/gi;

/** Markup between scripts: blank, but for the code of its event attributes. */
function handlersOnly(markup: string): string {
  let out = '';
  let from = 0;
  for (const m of markup.matchAll(HANDLER)) {
    const value = m.index + m[1]!.length;
    out += `${blank(markup.slice(from, value))} ${m[2]!.slice(1, -1)};`;
    from = value + m[2]!.length;
  }
  return out + blank(markup.slice(from));
}

/**
 * The JavaScript of an HTML page, each piece at its own line and column: its
 * `<script>` blocks and event attributes, everything else blank. Null when the
 * page has none.
 */
export function htmlScripts(source: string): string | null {
  const lower = source.toLowerCase();
  const next = /<!--|<(script|style)(?=[\s>])/g;
  let out = '';
  let from = 0;
  for (let m = next.exec(lower); m; m = next.exec(lower)) {
    const close = m[1] ? `</${m[1]}` : '-->';
    const open = m[1] ? lower.indexOf('>', m.index) : m.index + 3;
    const end = open < 0 ? -1 : lower.indexOf(close, open + 1);
    if (end < 0) break;
    out += handlersOnly(source.slice(from, m.index));
    const runs = m[1] === 'script' && isJavaScriptBlock(source.slice(m.index + 7, open));
    // The `;` stands on the closing tag's `<`: one script never runs into the next.
    out += blank(source.slice(m.index, open + 1)) + (runs ? `${source.slice(open + 1, end)};` : blank(source.slice(open + 1, end + 1)));
    from = next.lastIndex = end + 1;
  }
  out += handlersOnly(source.slice(from));
  return /[^\s;]/.test(out) ? out : null;
}

interface Declared { kind: NodeKind; name: string; start: number; end: number; refs: Array<{ name: string; at: number }> }

/** `model User { … }`, its enums, and the types its fields name. */
function prismaDeclarations(source: string): Declared[] {
  const found: Declared[] = [];
  let open: Declared | null = null;
  let at = 0;
  for (const line of source.split('\n')) {
    const code = line.replace(/\/\/.*$/, '');
    const head: RegExpExecArray | null = open ? null : /^\s*(model|view|type|enum)\s+(\w+)\s*\{/.exec(code);
    if (head) open = { kind: head[1] === 'enum' ? 'enum' : 'class', name: head[2]!, start: at, end: at, refs: [] };
    else if (open && /^\s*\}/.test(code)) {
      found.push({ ...open, end: at + line.length });
      open = null;
    } else if (open?.kind === 'class') {
      const type = /^(\s*\w+\s+)([A-Z]\w*)/.exec(code);
      if (type) open.refs.push({ name: type[2]!, at: at + type[1]!.length });
    }
    at += line.length + 1;
  }
  return found;
}

const PRISMA_SCALARS = new Set(['String', 'Boolean', 'Int', 'BigInt', 'Float', 'Decimal', 'DateTime', 'Json', 'Bytes', 'Unsupported']);

/** Where each statement starts and ends: at its `;` (or `DELIMITER`), never one in a string, a comment or a `$$` body. */
function sqlStatements(source: string): Array<{ start: number; end: number }> {
  const found: Array<{ start: number; end: number }> = [];
  const token = /--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|'(?:\\[\s\S]|[^'\\])*(?:'|$)|"[^"]*(?:"|$)|`[^`]*(?:`|$)|(\$\w*\$)|^[ \t]*DELIMITER[ \t]+(\S+)[^\n]*|;|\/\/|\$\$/gim;
  let delimiter = ';';
  let start = 0;
  for (let m = token.exec(source); m; m = token.exec(source)) {
    if (m[2]) {
      delimiter = m[2];
      start = token.lastIndex;
    } else if (m[0] === delimiter) {
      found.push({ start, end: m.index });
      start = token.lastIndex;
    } else if (m[1]) {
      const close = source.indexOf(m[1], token.lastIndex);
      if (close < 0) break;
      token.lastIndex = close + m[1].length;
    }
  }
  if (source.slice(start).trim()) found.push({ start, end: source.length });
  return found;
}

const SQL_NAME = '(?:[`"\\[]?\\w+[`"\\]]?\\s*\\.\\s*)*[`"\\[]?(\\w+)[`"\\]]?';
const SQL_CREATE = new RegExp(
  '^(?:\\s|--[^\\n]*(?:\\n|$)|/\\*[\\s\\S]*?\\*/)*(CREATE\\s+(?:OR\\s+(?:REPLACE|ALTER)\\s+)?(?:DEFINER\\s*=\\s*\\S+\\s+)?'
  + '(?:(?:GLOBAL|LOCAL|TEMP|TEMPORARY|UNLOGGED|MATERIALIZED|RECURSIVE|CONSTRAINT)\\s+)*'
  + '(TABLE|VIEW|FUNCTION|PROCEDURE|PROC|TRIGGER)\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?' + SQL_NAME + ')', 'i');
const SQL_REFERENCES = new RegExp('\\bREFERENCES\\s+' + SQL_NAME, 'gi');

/** `CREATE TABLE / VIEW / FUNCTION / PROCEDURE / TRIGGER`, and the tables a foreign key names. */
function sqlDeclarations(source: string): Declared[] {
  const found: Declared[] = [];
  for (const { start, end } of sqlStatements(source)) {
    const text = source.slice(start, end);
    const m = SQL_CREATE.exec(text);
    if (!m) continue;
    const table = /^(?:TABLE|VIEW)$/i.test(m[2]!);
    found.push({
      kind: table ? 'struct' : 'function',
      name: m[3]!,
      start: start + m[0].length - m[1]!.length,
      end,
      refs: table ? [...text.matchAll(SQL_REFERENCES)].map((r) => ({ name: r[1]!, at: start + r.index })) : [],
    });
  }
  return found;
}

/** Prisma models and SQL tables, views and routines, read without a grammar. */
export function extractSchema(filePath: string, source: string, language: Extract<Language, 'prisma' | 'sql'>): ExtractionResult {
  const startTime = Date.now();
  const starts = [0];
  for (let i = source.indexOf('\n'); i >= 0; i = source.indexOf('\n', i + 1)) starts.push(i + 1);
  const position = (offset: number): { line: number; column: number } => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= offset) lo = mid; else hi = mid - 1;
    }
    return { line: lo + 1, column: offset - starts[lo]! };
  };
  const file: Node = {
    id: `file:${filePath}`, kind: 'file', name: path.basename(filePath), qualifiedName: filePath, filePath, language,
    startLine: 1, endLine: starts.length, startColumn: 0, endColumn: 0, isExported: false, updatedAt: startTime,
  };
  const nodes: Node[] = [file];
  const edges: Edge[] = [];
  const unresolvedReferences: UnresolvedReference[] = [];
  for (const d of language === 'prisma' ? prismaDeclarations(source) : sqlDeclarations(source)) {
    const from = position(d.start);
    const to = position(d.end);
    const node: Node = {
      id: generateNodeId(filePath, d.kind, d.name, from.line), kind: d.kind, name: d.name, qualifiedName: d.name, filePath, language,
      startLine: from.line, endLine: to.line, startColumn: from.column, endColumn: to.column, isExported: true, updatedAt: startTime,
    };
    nodes.push(node);
    edges.push({ source: file.id, target: node.id, kind: 'contains' });
    for (const ref of d.refs) {
      if (ref.name === d.name || (language === 'prisma' && PRISMA_SCALARS.has(ref.name))) continue;
      unresolvedReferences.push({
        fromNodeId: node.id, referenceName: ref.name, referenceKind: 'references', ...position(ref.at), filePath, language,
      });
    }
  }
  return { nodes, edges, unresolvedReferences, errors: [], durationMs: Date.now() - startTime };
}
