import * as fs from 'fs';
import * as path from 'path';
import type GraphCall from '../index';
import type { Node } from '../types';
import { PHP_WP_CALLABLE_ARG } from '../extraction/function-ref';

// Inline HTML, heredocs and strings are consumed first, so a `//` inside them is not a comment.
const PHP_TOKEN = /\?>[\s\S]*?(?:<\?(?:php\b|=)?|$)|<<<[ \t]*(["']?)([A-Za-z_]\w*)\1[\s\S]*?\n[ \t]*\2(?!\w)|'(?:\\[\s\S]|[^'\\])*'|"(?:\\[\s\S]|[^"\\])*"|\/\/(?:(?!\?>)[^\n])*|#(?!\[)(?:(?!\?>)[^\n])*|\/\*[\s\S]*?(?:\*\/|$)/g;
const blank = (s: string) => s.replace(/[^\n]/g, ' ');

/** The source twice, offsets unchanged: without its comments, and with nothing but their text. */
function splitComments(source: string): { code: string; comments: string } {
  const src = `?>${source}`; // the file opens as inline HTML
  let code = '';
  let comments = '';
  let at = 0;
  for (const m of src.matchAll(PHP_TOKEN)) {
    const token = m[0];
    const between = src.slice(at, m.index);
    const isComment = token.startsWith('//') || token.startsWith('#') || token.startsWith('/*');
    code += between + (isComment ? blank(token) : token);
    comments += blank(between) + (isComment
      ? token.replace(/^(\/\/|#|\/\*+)|\*+\/$|^[ \t]*\*+/gm, blank)
      : blank(token));
    at = m.index + token.length;
  }
  return { code: (code + src.slice(at)).slice(2), comments: (comments + blank(src.slice(at))).slice(2) };
}

/** The comma-separated expressions from `start` to the bracket that closes them. */
function argumentsFrom(text: string, start: number): { args: string[]; end: number } {
  const args: string[] = [];
  let depth = 0;
  let quote = '';
  let from = start;
  let i = start;
  for (; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = '';
    } else if (ch === "'" || ch === '"') quote = ch;
    else if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') {
      if (depth === 0) break;
      depth--;
    } else if (ch === ',' && depth === 0) {
      args.push(text.slice(from, i).trim());
      from = i + 1;
    }
  }
  args.push(text.slice(from, i).trim());
  return { args, end: i };
}

const REGISTRARS = [...PHP_WP_CALLABLE_ARG.keys()].filter((name) => !/^(remove|has)_/.test(name));
const REGISTRAR_CALL = new RegExp(`(?<![\\w$>:])(${REGISTRARS.join('|')})\\s*\\(`, 'g');
const CALLBACK_KEY = /['"](?:permission_)?callback['"]\s*=>\s*/g;

/** Whether `value`, written in a file, names `target` as a callable. */
function names(value: string, target: Node, sameFile: boolean): boolean {
  const owner = target.kind === 'method' ? target.qualifiedName.split('::').slice(-2, -1)[0] : undefined;
  const text = /^(['"])\\?(.*)\1$/.exec(value)?.[2];
  if (!owner) return text === target.name;
  if (text === `${owner}::${target.name}`) return true;
  const pair = /^(?:\[|array\s*\()\s*&?\s*([\s\S]*?)\s*,\s*(['"])(\w+)\2\s*,?\s*[\])]$/.exec(value);
  if (!pair || pair[3] !== target.name) return false;
  const receiver = pair[1]!.replace(/^['"]|['"]$/g, '').replace(/::class$/, '');
  return /^(\$this|self|static|__CLASS__)$/.test(receiver) ? sameFile : receiver.split('\\').pop() === owner;
}

/** The first registration of `target` written in `text`. */
function registrationIn(text: string, target: Node, sameFile: boolean): { index: number; end: number } | undefined {
  for (const m of text.matchAll(REGISTRAR_CALL)) {
    const { args, end } = argumentsFrom(text, m.index + m[0].length);
    if (names(args[PHP_WP_CALLABLE_ARG.get(m[1]!)!] ?? '', target, sameFile)) return { index: m.index, end: end + 1 };
  }
  for (const m of text.matchAll(CALLBACK_KEY)) {
    const from = m.index + m[0].length;
    const value = argumentsFrom(text, from).args[0] ?? '';
    if (names(value, target, sameFile)) return { index: m.index, end: from + value.length };
  }
  return undefined;
}

/**
 * For a PHP function or method nothing calls: says that its WordPress
 * registration is commented out, so "switched off" is not read as "missed".
 * A note only — it makes no edge. Undefined when any live registration exists.
 */
export function commentedRegistrationNote(cg: GraphCall, targets: Node[]): string | undefined {
  const wanted = targets.filter((n) => n.language === 'php' && (n.kind === 'function' || n.kind === 'method'));
  if (wanted.length === 0) return undefined;
  let note: string | undefined;
  // shortcut: reads every PHP file per uncalled symbol; store these at index time if that gets slow.
  for (const file of cg.getFiles()) {
    if (file.language !== 'php') continue;
    let source: string;
    try {
      source = fs.readFileSync(path.join(cg.getProjectRoot(), file.path), 'utf-8');
    } catch {
      continue;
    }
    const mentioned = wanted.filter((n) => source.includes(n.name));
    if (mentioned.length === 0) continue;
    const { code, comments } = splitComments(source);
    for (const target of mentioned) {
      const sameFile = file.path === target.filePath;
      if (registrationIn(code, target, sameFile)) return undefined;
      const found = note ? undefined : registrationIn(comments, target, sameFile);
      if (!found) continue;
      const line = source.slice(0, found.index).split('\n').length;
      const snippet = comments.slice(found.index, found.end).replace(/\s+/g, ' ').trim().slice(0, 120);
      note = `Registration is commented out at ${file.path}:${line}: ${snippet}`;
    }
  }
  return note;
}
