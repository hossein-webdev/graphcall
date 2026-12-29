/**
 * A call's arguments read from source text. Apart from the synthesizers that use
 * it, so a read command can too without loading the resolver.
 */

/** Index of the `)` that closes the `(` at `open` (or `}` for a `{`), skipping strings; -1 if unbalanced. */
export function closeParen(s: string, open: number): number {
  const opener = s[open] === '{' ? '{' : '(';
  const closer = opener === '{' ? '}' : ')';
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    const ch = s[i];
    if (ch === '"' || ch === "'") {
      const q = ch;
      i++;
      while (i < s.length && s[i] !== q) {
        if (s[i] === '\\') i++;
        i++;
      }
      continue;
    }
    if (ch === '`') {
      i = templateEnd(s, i);
      continue;
    }
    if (ch === opener) depth++;
    else if (ch === closer) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Index of the backtick closing the template opening at `open`. */
function templateEnd(s: string, open: number): number {
  let i = open + 1;
  while (i < s.length) {
    const ch = s[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '`') return i;
    if (ch === '$' && s[i + 1] === '{') {
      let depth = 0;
      for (i = i + 1; i < s.length; i++) {
        if (s[i] === '{') depth++;
        else if (s[i] === '}') {
          depth--;
          if (depth === 0) break;
        } else if (s[i] === '`') i = templateEnd(s, i);
      }
    }
    i++;
  }
  return s.length;
}

/** The arguments of the call whose `(` is at `open` (or a `{`'s entries), split at depth-0 commas. */
export function argumentsAt(s: string, open: number): string[] | null {
  const close = closeParen(s, open);
  if (close < 0) return null;
  const inner = s.slice(open + 1, close);
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (c === '"' || c === "'") {
      const q = c;
      i++;
      while (i < inner.length && inner[i] !== q) {
        if (inner[i] === '\\') i++;
        i++;
      }
      continue;
    }
    if (c === '`') {
      i = templateEnd(inner, i);
      continue;
    }
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (c === ',' && depth === 0) {
      out.push(inner.slice(start, i));
      start = i + 1;
    }
  }
  out.push(inner.slice(start));
  return out.map((a) => a.trim()).filter((a, i) => a.length > 0 || i === 0);
}
