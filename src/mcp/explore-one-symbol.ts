/**
 * graphcall_explore's answer to a query that names ONE symbol (#3407).
 *
 * "What is X?", "who calls X?" and "what breaks if X changes?" reach explore as
 * a one-name query (`MODELS_MODULE_NAME`, `toValidURL callers`). Explore's
 * general path ranks files by their words, so it split the name into words and
 * filled its whole budget (~25,000 characters on a mid-size repo) with files
 * about `Snap`, `Center` and `THRESHOLD`, often without the one line that uses
 * the constant. The agent then grepped the name and opened every hit to name
 * its function: more tokens than not having graphcall at all.
 *
 * This answer is the definition's source and every line that depends on it,
 * each with the symbol it sits in and the line's text, so neither the grep nor
 * the Reads have anything left to find. It is as long as the symbol's use is,
 * not as long as the budget.
 */
import type GraphCall from '../index';
import type { Edge, Node, NodeKind } from '../types';
import { isQueryNameToken, isTestPath, hasCjk } from '../search/query-utils';
import { isConfigLeafNode } from '../utils';
import { findAllSymbols } from '../graph/named-symbol-flow';
import {
  collectReferenceSites,
  memberContainer,
  receiverIsLike,
  MEMBER_CONTAINER_KINDS,
  type ReferenceRelation,
  type ReferenceSite,
  type SymbolReferences,
  type TextMentions,
} from '../graph/symbol-references';
import { languageFamily } from '../graph/language-family';
import type { CallSiteRow } from '../graph/traversal';
import type { UnresolvedReference } from '../types';
import { ownDefinitions, standInFiles } from '../resolution/wordpress-stand-ins';
import { commentedRegistrationNote } from '../graph/commented-registration';

/**
 * Words a one-symbol question carries besides the name — what is asked about
 * it, and the question's own scaffolding. Lowercase only: `User` or `Value`
 * written by the agent is a name, never one of these.
 */
export const QUESTION_WORDS: ReadonlySet<string> = new Set([
  // the relation asked for
  'caller', 'callers', 'callee', 'callees', 'call', 'calls', 'called', 'calling',
  'use', 'uses', 'used', 'usage', 'usages', 'using', 'user', 'users',
  'reference', 'references', 'referenced', 'referencing', 'ref', 'refs',
  'dependent', 'dependents', 'depend', 'depends', 'dependency', 'dependencies',
  'impact', 'blast', 'radius', 'affect', 'affects', 'affected', 'break', 'breaks',
  'definition', 'defined', 'define', 'defines', 'declaration', 'declared', 'declare', 'declares',
  'implementation', 'implementations', 'implemented', 'implementer', 'implementers',
  'subclass', 'subclasses', 'override', 'overrides', 'overridden',
  'instantiated', 'instantiation', 'instantiations', 'instances', 'instance',
  'import', 'imports', 'imported', 'importer', 'importers',
  'value', 'type', 'signature', 'source', 'body', 'code',
  'site', 'sites', 'location', 'locations', 'place', 'places', 'occurrences',
  // the question around them
  'what', 'where', 'who', 'which', 'how', 'is', 'are', 'was', 'the', 'a', 'an', 'of', 'to',
  'in', 'on', 'by', 'for', 'from', 'and', 'or', 'it', 'its', 'this', 'that', 'does', 'do',
  'all', 'every', 'any', 'find', 'show', 'list', 'if', 'would', 'when', 'change', 'changes',
  'changed', 'changing', 'work', 'works',
]);

/**
 * The one symbol name an explore query asks about, or null when it names none
 * or several. `toValidURL callers`, `` `Engine.ServeHTTP` ``, "where is
 * noWritten defined?" each name one; a bag of names (a flow) or a question with
 * other content words does not, and keeps explore's general answer.
 */
export function oneSymbolQueryName(query: string): string | null {
  const names: string[] = [];
  for (const raw of query.split(/[\s,;?!]+/)) {
    const token = raw
      .replace(/^[`'"([{<]+/, '')
      .replace(/(?:\(\))?[`'")\]}>.:]*$/, '')
      .replace(/\(\)$/, '');
    if (!token) continue;
    if (token === token.toLowerCase() && QUESTION_WORDS.has(token)) continue;
    names.push(token);
    if (names.length > 1) return null;
  }
  const name = names[0];
  return name !== undefined && isQueryNameToken(name) ? name : null;
}

/**
 * A token written the way code names things: a capital, a digit, an underscore
 * or a qualifier in it (`Router`, `goValueIsCall`, `parse_args`, `pkg::run`). A
 * lowercase word may as well be English (`router`, `dispatch`), and is never
 * taken for a name here even when a symbol has that name.
 */
const WRITTEN_AS_CODE = /[\p{Lu}\p{N}_$]|\.|::/u;

/** A word only code writes: `a-b`, `a_b`, `a.b`, `a:b`, `a::b`, `camelCase`. */
const CODE_ONLY = /[\p{Ll}\p{N}]\p{Lu}|[\p{L}\p{N}](?:[-_.]|::?)[\p{L}\p{N}]/u;

/**
 * The names of a query made of nothing but names written like code (question
 * words aside), or null when it holds any other word, which may be English.
 */
export function codeOnlyQueryNames(query: string): string[] | null {
  const names: string[] = [];
  for (const raw of query.split(/[\s,;?!]+/)) {
    const token = raw.replace(/^[`'"([{<]+/, '').replace(/(?:\(\))?[`'")\]}>.:]*$/, '').replace(/\(\)$/, '');
    if (!token || (token === token.toLowerCase() && QUESTION_WORDS.has(token))) continue;
    // A CJK word beside a name (`NavMeshAgent类型`) is prose written without a space.
    if (!CODE_ONLY.test(token) || hasCjk(token)) return null;
    if (!names.includes(token)) names.push(token);
  }
  return names.length > 0 && names.length <= 16 ? names : null;
}

/** Words that say a name is a stylesheet's. */
const STYLE_WORDS = /^(?:css|class|classes|styles?|styled|styling|selectors?|stylesheet)$/i;

/**
 * The one name a query asks about that may be no symbol's but a string's
 * (`CASE-02-pending`) or a comment's: one code name, at most a plain word or two
 * beside it. Words joined by hyphens (`real-time`) are English beside others.
 */
export function writtenNameQuery(query: string): string | null {
  // A quoted sentence is text to find as written: `"Could not save the card"`.
  const phrase = /(["'`])(\S+(?: \S+)+)\1/.exec(query);
  if (phrase) {
    const beside = query.replace(phrase[0], ' ').split(/[\s,;:?!.]+/).filter((w) => w && !QUESTION_WORDS.has(w.toLowerCase()));
    return beside.length <= MAX_STRAY_WORDS ? phrase[2]! : null;
  }
  const names: string[] = [];
  let stray = 0;
  let selector = false;
  for (const raw of query.split(/[\s,;?!]+/)) {
    const token = raw.replace(/^[`'"([{<]+/, '').replace(/(?:\(\))?[`'")\]}>.:]*$/, '').replace(/\(\)$/, '');
    if (!token || (token === token.toLowerCase() && QUESTION_WORDS.has(token)) || STYLE_WORDS.test(token)) continue;
    // `.shop-card` in a stylesheet is `shop-card` in the markup.
    if (/^(?:\.|--)[\p{L}_][\w-]*$/u.test(token)) {
      selector = true;
      const name = token.replace(/^\./, '');
      if (!names.includes(name)) names.push(name);
    } else if (!CODE_ONLY.test(token) || hasCjk(token)) stray++;
    else if (!names.includes(token)) names.push(token);
  }
  const name = names.length === 1 ? names[0]! : null;
  if (!name || stray > MAX_STRAY_WORDS || (stray > 0 && !selector && /^\p{L}+(?:-\p{L}+)+$/u.test(name))) return null;
  return name;
}

/**
 * A query with text to find in it and something beside it: the quoted strings
 * and `area:action` keys as written, and the rest of the query. Null when there
 * is no such text, or nothing else.
 */
export function textBesideQuery(query: string): { texts: string[]; rest: string } | null {
  const texts: string[] = [];
  const rest = query
    .replace(/(["'`])([^"'`\n]{3,}?)\1(?=[\s,;:.?!)]|$)/g, (_, _quote, text: string) => { texts.push(text.trim()); return ' '; })
    .replace(/(?<![\w:./-])[a-z][\w-]*(?::[a-z][\w-]*)+(?![\w:/(])/g, (key) => { texts.push(key); return ' '; })
    .replace(/\s+/g, ' ').trim();
  // `Cart::check` stays one name.
  const left = rest.split(/[\s,;?!]+/).map((w) => w.replace(/^[('"`.:]+|[)'"`.:]+$/g, '')).filter((w) => w && !QUESTION_WORDS.has(w.toLowerCase()));
  return texts.length > 0 && left.length > 0 ? { texts: [...new Set(texts)], rest: left.join(' ') } : null;
}

/**
 * `ShopRegistry remove` where the type has no `remove` and other types do: the
 * type and the name asked for. Null when it has one, when nothing has (the name
 * is then a word beside the type's), or when the other name is a symbol of its
 * own, written like code and defined in a place or two (`ShopRegistry
 * openDrawer`). Both are asked for then.
 */
export function missingMember(cg: GraphCall, query: string): { type: Node; member: string; elsewhere: Node[] } | null {
  const tokens = queryNameTokens(query).filter((t) => !(t === t.toLowerCase() && QUESTION_WORDS.has(t)));
  if (tokens.length !== 2) return null;
  for (const [typeName, member] of [tokens, [...tokens].reverse()] as [string, string][]) {
    // `row helper` are two plain words, though C and Go write types that way.
    if (!WRITTEN_AS_CODE.test(typeName)) continue;
    const types = cg.getNodesByName(typeName).filter((n) => MEMBER_CONTAINER_KINDS.has(n.kind));
    if (types.length !== 1 || !/^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(member)) continue;
    const elsewhere = cg.getNodesByName(member).filter((n) => DEFINITION_KINDS.has(n.kind));
    if (elsewhere.length === 0
      || ((WRITTEN_AS_CODE.test(member) || CODE_ONLY.test(member)) && elsewhere.length <= 3)
      || cg.getChildren(types[0]!.id).some((n) => n.name === member)) return null;
    return { type: types[0]!, member, elsewhere };
  }
  return null;
}

/** A query that asks a question, rather than listing names. */
const SENTENCE = /(?:^|\s)(?:how|what|where|who|which|why|when|does|is|are)\s/i;

/** A word no sentence writes by accident: `a_b`, `camelCase`, `a::b` (`iOS` and `GitHub` are none). */
const IDENTIFIER = /[\p{L}\p{N}]_[\p{L}\p{N}]|^\p{Ll}{2,}[\p{L}\p{N}]*\p{Lu}\p{Ll}|::/u;

/**
 * The identifiers of a sentence that holds no other code the index defines
 * (`which callbacks hang on the order_lost hook`), or null. When the index has
 * none of them, the sentence asks about something it does not hold.
 */
export function sentenceNames(cg: GraphCall, query: string): string[] | null {
  const tokens = queryNameTokens(query);
  const names = tokens.filter((token) => IDENTIFIER.test(token));
  if (names.length === 0 || !SENTENCE.test(query)) return null;
  const other = tokens.some((token) => !names.includes(token)
    && (WRITTEN_AS_CODE.test(token) || CODE_ONLY.test(token)) && cg.getNodesByName(token).length > 0);
  return other ? null : names;
}

/**
 * `AcmeLinkService unlink`, in either order and with question words beside:
 * one type and one member of it name that member. Null for any other query.
 */
export function typeMemberQuery(cg: GraphCall, query: string): { name: string; defs: Node[]; types: Node[] } | null {
  const tokens = queryNameTokens(query);
  if (tokens.length < 2 || tokens.length > 4) return null;
  for (const type of tokens) {
    const types = cg.getNodesByName(type).filter((n) => MEMBER_CONTAINER_KINDS.has(n.kind));
    if (types.length === 0) continue;
    let member: { name: string; defs: Node[] } | null = null;
    for (const token of tokens) {
      if (token === type) continue;
      const name = `${type}.${token}`;
      const defs = oneSymbolDefinitions(cg, name);
      if (!defs) {
        if (QUESTION_WORDS.has(token)) continue;
        return null;
      }
      if (member) return null;
      member = { name, defs };
    }
    if (member) return { ...member, types };
  }
  return null;
}

/** Symbols a query may be anchored on: more is a survey of an area. */
export const MAX_NAMED_SYMBOLS = 8;

/** The tokens of `query` that can be a name, in the order written, once each. */
function queryNameTokens(query: string): string[] {
  const tokens: string[] = [];
  for (const raw of query.split(/[\s,;?!]+/)) {
    const token = raw
      .replace(/^[`'"([{<]+/, '')
      .replace(/(?:\(\))?[`'")\]}>.:]*$/, '')
      .replace(/\(\)$/, '');
    if (!token || !isQueryNameToken(token)) continue;
    if (!tokens.includes(token)) tokens.push(token);
  }
  return tokens;
}

/** The tokens of `query` written like code, in the order written, once each. */
export function codeShapedQueryTokens(query: string): string[] {
  return queryNameTokens(query).filter((token) => WRITTEN_AS_CODE.test(token));
}

/** The symbols a query names: the names as written, and what they define. */
export interface NamedSymbolAnchors {
  /** The names anchored on, as written. */
  names: string[];
  defs: Node[];
  /**
   * Every token of the query written like code, an anchor or not (a name with
   * more definitions than one symbol has). Each is looked up as an exact name.
   */
  written: string[];
}

/**
 * The symbols a query is ANCHORED on: its tokens that are written like code
 * and that the index defines ({@link oneSymbolDefinitions}: one to three
 * hand-written definitions each), when there are two to
 * {@link MAX_NAMED_SYMBOLS} of them.
 *
 * The query may hold other things beside them, and usually does: words for
 * what is wanted of those symbols (`getCallSites getIncomingEdges callers
 * order`), a name the index does not have, a name with more definitions than
 * one symbol has. None of that makes the code asked about any less the code
 * named. A token written like code that is no anchor is still looked up as an
 * exact name ({@link NamedSymbolAnchors.written}); it is only not what the
 * answer is sized to.
 *
 * Once a query is anchored, a lowercase word in it that the index defines is a
 * name too, unless it is one of the words a question is asked with
 * ({@link QUESTION_WORDS}): `parseToken expire_token validate` names three
 * functions in the languages whose names are single lowercase words (C, Go,
 * Python, Ruby, Rust), and the third was found by the word search before an
 * anchored query stopped running it. Such a word never makes a query anchored
 * and does not count toward the cap, so which queries are anchored is decided
 * by the names written like code alone.
 *
 * Null with fewer than two anchors written like code: one name and question
 * words is the one-symbol answer, one name among other words describes an
 * area, and so does a query with no name. Null past the cap, which is a survey.
 */
export function namedSymbolAnchors(cg: GraphCall, query: string): NamedSymbolAnchors | null {
  const names: string[] = [];
  const defs = new Map<string, Node>();
  const tokens = queryNameTokens(query);
  const written = tokens.filter((token) => WRITTEN_AS_CODE.test(token));
  for (const token of written) {
    const found = oneSymbolDefinitions(cg, token, ANCHOR_KINDS);
    if (!found) continue;
    names.push(token);
    if (names.length > MAX_NAMED_SYMBOLS) return null;
    for (const def of found) defs.set(def.id, def);
  }
  if (names.length < 2) return null;
  for (const word of tokens) {
    if (WRITTEN_AS_CODE.test(word) || QUESTION_WORDS.has(word)) continue;
    const found = oneSymbolDefinitions(cg, word, ANCHOR_KINDS);
    if (!found) continue;
    names.push(word);
    for (const def of found) defs.set(def.id, def);
  }
  return { names, defs: [...defs.values()], written };
}

/** What a runtime's error message holds. */
const ERROR_TEXT = /\b(?:(?:Fatal|Parse) error|Uncaught|TypeError|ValueError|ArgumentCountError|Traceback|Undefined (?:variable|array key|index|property|offset|method|function|constant)|Call to (?:a member|undefined|private|protected)|Argument #\d|must be of type|null given)\b|\b(?:Warning|Notice|Deprecated|Exception|Error): /;

/**
 * The names written like code in a pasted error message (`Uncaught TypeError:
 * count(): Argument #1 must be of type array, null given in Cart::total`): its
 * other words are the runtime's, though a symbol may be named `given`. Null
 * when it is no such message, or the index defines none of them.
 */
export function errorMessageNames(cg: GraphCall, query: string): string[] | null {
  if (!ERROR_TEXT.test(query) || SENTENCE.test(query.split(/\s+/)[0]! + ' ') || /\?\s*$/.test(query)) return null;
  // A quoted sentence is text to find.
  if (/(["`])\S+ [^"`]*\1/.test(query)) return null;
  const names = queryNameTokens(query).filter((token) => CODE_ONLY.test(token) && !hasCjk(token));
  const known = names.filter((name) => oneSymbolDefinitions(cg, name) !== null);
  return known.length > 0 ? names.filter((name) => known.includes(name) || !/(?:Error|Exception|Warning)$/.test(name)) : null;
}

/** What a program tells its user, and a question about code does not say. */
const TOLD = /\b(?:your|you|please|sorry|try again|could(?: not|n't)|cannot|can't|unable to|failed to|must be|is required|is invalid|not (?:found|allowed|available)|no longer|successfully|has been|have been)\b/i;
/** How a request for code starts. */
const ASKED = /^(?:how|what|where|who|which|why|when|does|do|is|are|can|find|show|list|explain|describe|trace|locate|give|tell|look|explore|understand|check|i|we|need|want|please)\b/i;

/**
 * A query that is one sentence a program shows (`Your cart could not be saved,
 * please try again.`): text to find as written. Null for a question, a request,
 * and anything holding a name written like code.
 */
export function shownSentence(query: string): string | null {
  const text = query.trim();
  const words = text.split(/\s+/);
  if (words.length < 5 || !/^\p{Lu}.*[.!…]$/u.test(text) || ASKED.test(text) || !TOLD.test(text)) return null;
  return words.some((word) => CODE_ONLY.test(word.replace(/^\W+|\W+$/g, '')) && !/^\p{L}+(?:-\p{L}+)+$/u.test(word.replace(/^\W+|\W+$/g, ''))) ? null : text.replace(/[.!…]+$/, '');
}

/** Words beside a type and its members past which a query describes something. */
const MAX_WORDS_BESIDE_MEMBERS = 4;

/**
 * `ShopOrders register create`: one type and two or more of its members, with a
 * few plain words beside them. They are that type's, whatever else has the name.
 * Null when the query names other code too, or is a question.
 */
export function typeMembersQuery(cg: GraphCall, query: string): { type: Node; defs: Node[] } | null {
  if (SENTENCE.test(query)) return null;
  const tokens = queryNameTokens(query).filter((token) => !(token === token.toLowerCase() && QUESTION_WORDS.has(token)));
  const types = tokens.filter((token) => WRITTEN_AS_CODE.test(token))
    .flatMap((token) => (oneSymbolDefinitions(cg, token, MEMBER_CONTAINER_KINDS) ?? []).map((type) => ({ token, type })));
  if (types.length !== 1) return null;
  const { token: typeName, type } = types[0]!;
  const members = cg.getChildren(type.id).filter((n) => CALLABLE_KINDS.has(n.kind));
  const defs: Node[] = [];
  let beside = 0;
  for (const token of tokens) {
    if (token === typeName) continue;
    const own = members.filter((n) => n.name === token);
    if (own.length > 0) {
      // The other half of the same member: a C++ body, a MyBatis statement.
      const paths = new Set(own.map((n) => n.qualifiedName.replace(/::/g, '.')));
      defs.push(...own, ...cg.getNodesByName(token).filter((n) => paths.has(n.qualifiedName.replace(/::/g, '.')) && CALLABLE_KINDS.has(n.kind) && !own.some((o) => o.id === n.id)));
    } else if (CODE_ONLY.test(token)) return null;
    else beside++;
  }
  return defs.length >= 2 && beside <= MAX_WORDS_BESIDE_MEMBERS ? { type, defs } : null;
}

/** A query of exact names with something beside them that changes nothing about what is asked. */
export interface LoneName {
  names: string[];
  defs: Node[];
  /** Code names beside them that the index has nowhere. */
  missing: string[];
  /** Code names no symbol has, which a signature, a string or a comment writes. */
  written: string[];
  /** Plain words that name more symbols than an answer can show. */
  common: string[];
}

/** Words joined by hyphens with a digit or two capitals in them (`CASE-02-pending`), not `re-index`. */
const LABEL = /^(?=.*(?:\d|[A-Z]{2}))[A-Za-z0-9]+(?:-[A-Za-z0-9]+)+$/;

/** Plain words beside a name past which a query is describing something. */
const MAX_STRAY_WORDS = 2;
/** The same for a query that lists words after an exact name and asks no question. */
const MAX_LISTED_WORDS = 6;

/**
 * `renderPanel shortcode`, `noSuchName sendRoute`: one name only code writes
 * (`a_b`, `camelCase`, `a.b`), and beside it code names the index lacks or a
 * plain word or two. They ask about that name. A plain word the index defines
 * is asked about too, unless the query is a question (`how does submitOrder
 * reach transition`), which the general path answers. A code name no symbol has
 * but a string or a comment does is text to find; a plain word that names many
 * symbols is said to and left out. Null for any other query, and for a code name
 * the index has but not as one to three definitions.
 */
export function loneNameQuery(cg: GraphCall, query: string, isMissing: (name: string) => boolean): LoneName | null {
  const names: string[] = [];
  const defs: Node[] = [];
  const missing: string[] = [];
  const written: string[] = [];
  const common: string[] = [];
  const words: string[] = [];
  // `CASE-02`: a label, which no symbol is named. A text may write it.
  for (const raw of query.split(/[\s,;?!'"`()]+/)) if (LABEL.test(raw)) written.push(raw);
  for (const token of queryNameTokens(query)) {
    if (token === token.toLowerCase() && QUESTION_WORDS.has(token)) continue;
    if (!CODE_ONLY.test(token) || hasCjk(token)) { words.push(token); continue; }
    const found = oneSymbolDefinitions(cg, token);
    if (found) { names.push(token); defs.push(...found); }
    else if (cg.getNodesByName(token).length === 0) (isMissing(token) ? missing : written).push(token);
    else return null;
  }
  if (names.length !== 1 || words.length > (SENTENCE.test(query) ? MAX_STRAY_WORDS : MAX_LISTED_WORDS)) return null;
  let stray = 0;
  for (const word of words) {
    const found = oneSymbolDefinitions(cg, word);
    // A plain word only tests have a symbol for is a word.
    const known = cg.getNodesByName(word).some((n) => !isTestPath(n.filePath));
    if (found && known && !SENTENCE.test(query)) { names.push(word); defs.push(...found); }
    else if (!known) stray++;
    else if (SENTENCE.test(query)) return null;
    else common.push(word);
  }
  return missing.length + written.length + common.length + stray + names.length > 1 ? { names, defs, missing, written, common } : null;
}

/** The node the index keeps for a hook's name (`do_action('x')`, `add_action('x', …)`). */
export const isHookNode = (node: Node): boolean => node.signature?.startsWith('WordPress hook ') === true;

/** Words that ask for what happens at a hook, beside its name. */
export const FLOW_WORDS = /^(?:happens?|runs?|flows?|actions?|filters?|hooks?|fires?|fired|triggers?|triggered|starts?|then|after|next)$/i;

/** Words that ask what a hook runs. */
const HOOK_WORDS = /^(?:call-?backs?|listen\w*|hook(?:s|ed)?|handlers?|subscribers?|hang\w*|attached|registered)$/i;

/**
 * `which callbacks are hooked on order_failed`: a question whose only code name
 * is a hook's asks about that hook, whatever other words it holds.
 */
export function hookQuestion(cg: GraphCall, query: string): { name: string; defs: Node[] } | null {
  const tokens = queryNameTokens(query);
  if (!tokens.some((token) => HOOK_WORDS.test(token))) return null;
  let code = tokens.filter((token) => CODE_ONLY.test(token));
  // `init` is one plain word: it has to be the only word that is not the question's.
  if (code.length === 0) code = tokens.filter((token) => !HOOK_WORDS.test(token) && !FLOW_WORDS.test(token) && !QUESTION_WORDS.has(token));
  if (code.length !== 1) return null;
  const defs = cg.getNodesByName(code[0]!).filter(isHookNode);
  return defs.length > 0 ? { name: code[0]!, defs: defs.slice(0, MAX_ONE_SYMBOL_DEFINITIONS) } : null;
}

/** Node kinds that are a definition a one-symbol answer can be about. */
const DEFINITION_KINDS: ReadonlySet<NodeKind> = new Set<NodeKind>([
  'function', 'method', 'component', 'class', 'struct', 'interface', 'trait', 'protocol',
  'enum', 'union', 'type_alias', 'variable', 'constant', 'property', 'field', 'enum_member',
]);

/**
 * What a query anchored on several names may name: any of the above, and the
 * containers a one-symbol answer leaves to the general path, which a language
 * may make of its main unit (a Scala `object`, a Ruby or Elixir module, a
 * Pascal unit, a COBOL program, a C++ or C# namespace). Without them
 * `Big thing50 thing102` in Scala was anchored on the two methods and never
 * showed `object Big`.
 */
const ANCHOR_KINDS: ReadonlySet<NodeKind> = new Set<NodeKind>([...DEFINITION_KINDS, 'module', 'namespace']);

/** Definitions per answer: more is an overloaded name, which explore's general path ranks. */
export const MAX_ONE_SYMBOL_DEFINITIONS = 3;

/**
 * What `name` defines: its hand-written, non-test definitions when it has any,
 * else all of them. Null for none, or more than {@link MAX_ONE_SYMBOL_DEFINITIONS}.
 *
 * Null too for a dotted name that only tests define under that spelling while
 * the project defines its last part (#3428). `res.send = function send(…)` is
 * the project's `send`, a node named `send`; a test's `var res = { send:
 * function (…) {…} }` is a node whose qualified name is `res.send`, and it is
 * the only one the dotted name finds. That mock was then the whole answer,
 * "no references outside tests", with the project's function not mentioned.
 * Which `send` is meant is the ranked answer's to work out, as it did before
 * there was a one-symbol answer.
 */
export function oneSymbolDefinitions(
  cg: GraphCall,
  name: string,
  kinds: ReadonlySet<NodeKind> = DEFINITION_KINDS,
): Node[] | null {
  const qualified = /[.\/]|::/.test(name);
  let nodes = (qualified ? findAllSymbols(cg, name).nodes : cg.getNodesByName(name))
    .filter((n) => kinds.has(n.kind));
  nodes = [...new Map(nodes.map((n) => [n.id, n])).values()];
  if (nodes.length === 0) return null;
  const isGenerated = cg.generatedFilePredicate(nodes.map((n) => n.filePath));
  const handWritten = nodes.filter((n) => !isGenerated(n.filePath));
  if (handWritten.length > 0) nodes = handWritten;
  const nonTest = nodes.filter((n) => !isTestPath(n.filePath));
  if (nonTest.length > 0) nodes = nonTest;
  else if (qualified) {
    const last = name.split(/::|[.\/]/).pop() ?? '';
    if (last && cg.getNodesByName(last).some((n) => kinds.has(n.kind) && !isTestPath(n.filePath))) return null;
  }
  if (nodes.length > 1 && nodes.every((n) => n.language === 'php')) {
    // A test script's copy of a class or of a WordPress function is not the one asked about.
    const isCopy = phpCopies(cg);
    const own = nodes.filter((n) => !isCopy(n.filePath));
    if (own.length > 0) nodes = own;
    // Only such copies: one stands for the others, which the answer counts.
    else if (new Set(nodes.map((n) => n.qualifiedName)).size === 1) nodes = nodes.slice(0, 1);
  }
  if (nodes.length > MAX_ONE_SYMBOL_DEFINITIONS) return null;
  return nodes.sort((a, b) => a.filePath.localeCompare(b.filePath) || a.startLine - b.startLine);
}

/** What the renderer needs from the tool handler. */
export interface OneSymbolContext {
  cg: GraphCall;
  /** Hard cap on the answer, in characters (the project tier's explore ceiling). */
  maxChars: number;
  /** Source characters the definitions' bodies may take, together. */
  bodyChars: number;
  /** A file's lines, or null when unreadable or changed on disk since it was indexed. */
  readLines: (filePath: string) => readonly string[] | null;
  /** Whether a symbol is test code (by its file, or a test block inside one). */
  isTest: (node: Node) => boolean;
  /** The label a synthesized (dynamic-dispatch) edge carries, or null for a parsed one. */
  synthNote: (edge: Edge) => string | null;
  /** The note a cut body ends with, naming the explore query for the rest (explore's own wording). */
  elidedNote: (filePath: string, name: string, from: number, to: number) => string;
  /**
   * For dependents no test calls directly: whether tests reach them through
   * their callers (`tested via callers: …`), or what was searched.
   */
  testsThroughCallers: (dependents: Node[]) => string;
  /** Whether graphcall_node is on the tool list, so a follow-up may name it. */
  nodeServed: boolean;
  /** Every line of the indexed files that writes `name`. */
  textMentions: (name: string) => TextMentions;
}

/** What one rendered answer holds. */
export interface OneSymbolAnswer {
  text: string;
  /** The definition source the answer shows, for the session record. */
  shown: Array<{ filePath: string; start: number; end: number; chars: number }>;
  /** Every file the answer reads from (for the freshness check). */
  files: string[];
}

/** List caps, halved until the answer fits. */
interface Caps {
  sites: number;
  testFiles: number;
  /** Tests named across all test files. */
  testOwners: number;
  unlinked: number;
  holders: number;
  holderSites: number;
  callees: number;
  members: number;
}

const FULL_CAPS: Caps = {
  sites: 40, testFiles: 12, testOwners: 60, unlinked: 10,
  holders: 3, holderSites: 8, callees: 12, members: 80,
};

/** Lines listed for one test before "+N more". */
const MAX_LINES_PER_TEST = 5;

/** Languages that write a member path with `::` (everyone else reads `.`). */
const DOUBLE_COLON_LANGUAGES = new Set(['rust', 'cpp', 'c', 'php', 'perl']);

/** `BaseModelAdmin.to_field_allowed` — a symbol the way its language spells a member path. */
export function displayName(node: Node): string {
  if (isHookNode(node)) return node.name;
  const q = node.qualifiedName || node.name;
  return DOUBLE_COLON_LANGUAGES.has(node.language) ? q : q.replace(/::/g, '.');
}

/** `text` as inline code, whatever backticks it holds. */
function inlineCode(text: string): string {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = '`'.repeat(longest + 1);
  const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${text}${pad}${fence}`;
}

const MAX_SITE_TEXT = 160;

/** One source line as an answer shows it: trimmed, and cut when long. */
function siteText(lines: readonly string[] | null, line: number): string | null {
  if (!lines || line <= 0 || line > lines.length) return null;
  const text = lines[line - 1]!.trim();
  if (!text) return null;
  return text.length > MAX_SITE_TEXT ? `${text.slice(0, MAX_SITE_TEXT - 1)}…` : text;
}

const RELATION_TITLE: Record<ReferenceRelation, string> = {
  extends: 'Extended by',
  implements: 'Implemented by',
  overrides: 'Overridden by',
  instantiates: 'Instantiated by',
  calls: 'Called by',
  uses: 'Used by',
  exports: 'Re-exported by',
  imports: 'Imported by',
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Kinds whose uses are worth one more hop: a value that hands the definition on. */
const HOLDER_KINDS: ReadonlySet<NodeKind> = new Set<NodeKind>(['variable', 'constant', 'property', 'field']);

/** Callable kinds: these get their callees listed. */
const CALLABLE_KINDS: ReadonlySet<NodeKind> = new Set<NodeKind>(['function', 'method', 'component']);

/**
 * The answer for `defs` (from {@link oneSymbolDefinitions}), or null when a
 * definition's own file can't be read — explore's general path then answers,
 * with its handling for files that changed since indexing.
 */
export function renderOneSymbolAnswer(ctx: OneSymbolContext, name: string, defs: readonly Node[]): OneSymbolAnswer | null {
  if (defs.some((d) => ctx.readLines(d.filePath) === null)) return null;
  const collected = defs.map((def) => ({
    def,
    refs: collectReferenceSites(ctx.cg, def, {
      readLines: ctx.readLines,
      unlinkedLimit: FULL_CAPS.unlinked,
      maxScannedFiles: 200,
    }),
  }));

  let caps = FULL_CAPS;
  let bodyChars = ctx.bodyChars;
  const memo: Memo = { holders: new Map(), testNotes: new Map(), callees: new Map() };
  for (let attempt = 0; ; attempt++) {
    const answer = compose(ctx, memo, name, collected, caps, bodyChars);
    if (answer.text.length <= ctx.maxChars || attempt >= 4) {
      if (answer.text.length > ctx.maxChars) answer.text = cutAtLine(answer.text, ctx.maxChars);
      return answer;
    }
    caps = halve(caps);
    bodyChars = Math.floor(bodyChars * 0.7);
  }
}

function halve(c: Caps): Caps {
  const h = (n: number, min: number) => Math.max(min, Math.floor(n / 2));
  return {
    sites: h(c.sites, 5), testFiles: h(c.testFiles, 3), testOwners: h(c.testOwners, 10),
    unlinked: h(c.unlinked, 3), holders: h(c.holders, 1), holderSites: h(c.holderSites, 3),
    callees: h(c.callees, 4), members: h(c.members, 15),
  };
}

function cutAtLine(text: string, max: number): string {
  const cut = text.slice(0, max - 40);
  const at = cut.lastIndexOf('\n');
  return `${at > 0 ? cut.slice(0, at) : cut}\n… (cut to fit the answer's size limit)`;
}

type Collected = { def: Node; refs: SymbolReferences };

/** Lookups that don't depend on the caps, kept across the shrink-to-fit attempts. */
interface Memo {
  /** Whether a file holds config keys, whose lines are never quoted (#383). */
  secretFiles?: Map<string, boolean>;
  holders: Map<string, SymbolReferences | null>;
  testNotes: Map<string, string>;
  callees: Map<string, CallSiteRow[]>;
}

function compose(
  ctx: OneSymbolContext,
  memo: Memo,
  name: string,
  collected: readonly Collected[],
  caps: Caps,
  bodyChars: number,
): OneSymbolAnswer {
  const out: string[] = [];
  const shown: OneSymbolAnswer['shown'] = [];
  const files = new Set<string>();
  const perDefBody = Math.floor(bodyChars / collected.length);
  const perDefCaps = collected.length === 1 ? caps : halve(caps);

  if (collected.length > 1) {
    out.push(`**${collected.length} definitions named \`${name}\`** — each with every place that depends on it.`, '');
  }
  for (const [i, { def, refs }] of collected.entries()) {
    if (i > 0) out.push('---', '');
    renderDefinition(ctx, memo, def, refs, perDefCaps, perDefBody, out, shown, files, collected);
  }
  const copies = testCopies(ctx, collected.map(({ def }) => def));
  if (copies.length > 0) {
    out.push(`> ${plural(copies.length, 'test script')} ${copies.length === 1 ? 'defines a stand-in' : 'define stand-ins'} of that name, not linked here: ${
      copies.slice(0, 3).map((n) => `\`${n.filePath}:${n.startLine}\``).join(', ')}${copies.length > 3 ? `, +${copies.length - 3} more` : ''}.`);
  }
  return { text: out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd(), shown, files: [...files] };
}

/** Whether a PHP file holds test scripts' copies of a plugin's own code. */
const phpCopies = (cg: GraphCall): ((filePath: string) => boolean) =>
  ownDefinitions(standInFiles((file) => cg.getNodesInFile(file)), () => cg.getFiles().map((f) => f.path)).isCopy;

/** The definitions of the same PHP name in test scripts: PHP runs one of a name, so these take its place there. */
function testCopies(ctx: OneSymbolContext, defs: readonly Node[]): Node[] {
  const def = defs[0]!;
  if (def.language !== 'php') return [];
  const others = ctx.cg.getNodesByName(def.name).filter((n) =>
    n.kind === def.kind && n.qualifiedName === def.qualifiedName && n.filePath !== def.filePath && !defs.includes(n));
  if (others.length === 0) return others;
  const isCopy = phpCopies(ctx.cg);
  return others.filter((n) => isCopy(n.filePath) || ctx.isTest(n));
}

/** Where the members of a type are used: on how many lines each, and the lines. */
function memberUses(cg: GraphCall, def: Node): { counts: Map<string, number>; lines: Set<string> } {
  const counts = new Map<string, number>();
  const lines = new Set<string>();
  if (!MEMBER_CONTAINER_KINDS.has(def.kind)) return { counts, lines };
  for (const member of cg.getChildren(def.id).slice(0, 300)) {
    const own = new Set<string>();
    for (const edge of cg.getIncomingEdges(member.id)) {
      if (edge.kind === 'contains' || edge.source === member.id || !edge.line) continue;
      own.add(`${cg.getNode(edge.source)?.filePath ?? ''}\0${edge.line}`);
    }
    if (own.size > 0) counts.set(member.name, (counts.get(member.name) ?? 0) + own.size);
    for (const line of own) lines.add(line);
  }
  return { counts, lines };
}

function renderDefinition(
  ctx: OneSymbolContext,
  memo: Memo,
  def: Node,
  refs: SymbolReferences,
  caps: Caps,
  bodyChars: number,
  out: string[],
  shown: OneSymbolAnswer['shown'],
  files: Set<string>,
  /** Every definition of the answer with its references: their lines are not other mentions. */
  siblings: readonly Collected[],
): void {
  renderBody(ctx, def, refs, bodyChars, caps.members, out, shown, files);
  const cut = renderDependents(ctx, memo, def, refs, caps, out, files);
  renderFooter(ctx, def, refs, cut, siblings, out);
}

const isEntry = (s: ReferenceSite) => s.relation === 'imports' || s.relation === 'exports';

function isTestSiteOf(ctx: OneSymbolContext): (s: ReferenceSite) => boolean {
  return (s) => (s.owner ? ctx.isTest(s.owner) : isTestPath(s.filePath));
}

/** A definition's sites, split the way both halves of an answer read them. */
function splitSites(refs: SymbolReferences, isTestSite: (s: ReferenceSite) => boolean) {
  const production = refs.sites.filter((s) => !isTestSite(s));
  return {
    production,
    // A test file's import of the name says nothing its uses don't.
    tests: refs.sites.filter((s) => isTestSite(s) && !isEntry(s)),
    usageSites: production.filter((s) => !isEntry(s)),
  };
}

/** The heading and source of one definition. `refs` is null for a symbol only on the path. */
function renderBody(
  ctx: OneSymbolContext,
  def: Node,
  refs: SymbolReferences | null,
  bodyChars: number,
  maxMembers: number,
  out: string[],
  shown: OneSymbolAnswer['shown'],
  files: Set<string>,
  focusLines: readonly number[] = [],
  /** One heading line, for an answer of several definitions. */
  compact = false,
): void {
  const cg = ctx.cg;
  files.add(def.filePath);
  const end = def.endLine ?? def.startLine;
  const span = end > def.startLine ? `${def.startLine}-${end}` : `${def.startLine}`;

  const kindLabel = isHookNode(def) ? 'WordPress hook' : def.kind.replace(/_/g, ' ');
  const { tests, usageSites } = splitSites(refs ?? { sites: [], unlinked: [], unlinkedTotal: 0, otherSameName: 0 }, isTestSiteOf(ctx));
  const usageFiles = new Set(usageSites.map((s) => s.filePath));
  const off = refs && usageSites.length + tests.length === 0 ? commentedRegistrationNote(cg, [def]) : undefined;
  const summary = !refs
    ? 'on the call path between the named symbols'
    : off
    ? `no active callers. ${off}`
    : usageSites.length > 0
    ? `${plural(usageSites.length, 'site')} in ${plural(usageFiles.size, 'file')} ${usageSites.length === 1 ? 'depends' : 'depend'} on it${tests.length > 0 ? `, plus ${plural(tests.length, 'site')} in tests` : ''}`
    : tests.length > 0
      ? `no references outside tests; ${plural(tests.length, 'site')} in tests`
      : refs.unlinkedTotal > 0
        ? `no reference the index could tie to it; same-named ones it could not tie to any definition are listed below`
        : memberUses(cg, def).lines.size > 0 ? 'used through its members' : 'nothing in the index is linked to it';
  if (!compact) out.push(`**\`${displayName(def)}\`** (${kindLabel}) — defined at \`${def.filePath}:${def.startLine}\`; ${summary}.`, '');

  // A hook has no source of its own: the lines that fire it and listen are below.
  if (isHookNode(def)) return;

  // The definition's source.
  const lines = ctx.readLines(def.filePath)!;
  const what = compact ? `\`${displayName(def)}\` (${kindLabel}${refs ? '' : ', on the path'}), ` : `\`${def.name}\`, `;
  // Several definitions have no summary line; a switched-off one still says so.
  const switchedOff = compact && off ? ` — no active callers. ${off}` : '';
  out.push(`**\`${def.filePath}\`** — ${what}line${end > def.startLine ? 's' : ''} ${span}${switchedOff}`, '');
  // SECURITY (#383): a config key's line, and the lines that use it, carry
  // values (`key = secret`, `env('X', 'sk_…')`): places are listed, text is not.
  const bare = isConfigLeafNode(def);
  const body = bare
    ? { text: def.signature ?? def.name, note: null, cut: false, shownFrom: 1, shownTo: 0 }
    : definitionSource(ctx, def, lines, bodyChars, maxMembers, focusLines);
  out.push('```' + (def.language || ''), body.text, '```');
  if (body.note) out.push(body.note);
  out.push('');
  if (body.cut) {
    out.push(`> Some file sections were trimmed for size: the rest of \`${def.name}\` is one \`graphcall_explore\`${ctx.nodeServed ? ' (or `graphcall_node`)' : ''} away, with the line range named where the body stops.`, '');
  }
  if (body.shownTo >= body.shownFrom) {
    shown.push({ filePath: def.filePath, start: body.shownFrom, end: body.shownTo, chars: body.text.length });
  }

}

/** Everything that depends on a definition, and what it calls: one line each. */
function renderDependents(
  ctx: OneSymbolContext,
  memo: Memo,
  def: Node,
  refs: SymbolReferences,
  caps: Caps,
  out: string[],
  files: Set<string>,
): boolean {
  let cut = false;
  const cg = ctx.cg;
  const { production, tests, usageSites } = splitSites(refs, isTestSiteOf(ctx));
  const bare = isConfigLeafNode(def);
  let memberNames = new Set<string>();
  if (MEMBER_CONTAINER_KINDS.has(def.kind)) {
    try { memberNames = new Set(cg.getChildren(def.id).map((c) => c.name)); } catch { /* none */ }
  }

  // A hook's listeners first: they are what naming the hook asks about.
  const listens = (s: ReferenceSite) => s.edge?.metadata?.access === 'listens to';
  const listening = usageSites.filter(listens);
  if (listening.length > 0) {
    out.push(`**Listeners** (${listening.length})`);
    for (const site of listening.slice(0, caps.sites)) {
      files.add(site.filePath);
      const who = site.owner && site.owner.kind !== 'file' ? `${relatedLine(site.owner)}, registered at ` : '';
      // The site is in the listener's file; the `add_action` may be in another.
      const registered = site.edge?.metadata?.registeredAt;
      out.push(`- ${who}\`${typeof registered === 'string' ? registered : `${site.filePath}:${site.line}`}\``);
    }
    if (listening.length > caps.sites) {
      cut = true;
      out.push(`- +${listening.length - caps.sites} more`);
    }
    out.push('');
  }

  // Production sites, by relation.
  const sited = usageSites.filter((s) => !listens(s));
  const listed = sited.slice(0, caps.sites);
  let holders = 0;
  for (const relation of ['extends', 'implements', 'overrides', 'instantiates', 'calls', 'uses'] as const) {
    const group = listed.filter((s) => s.relation === relation);
    if (group.length === 0) continue;
    const total = sited.filter((s) => s.relation === relation).length;
    const groupFiles = new Set(sited.filter((s) => s.relation === relation).map((s) => s.filePath)).size;
    out.push(`**${relation === 'instantiates' && def.language === 'prisma' ? 'Queried by' : RELATION_TITLE[relation]}** (${plural(total, 'site')}, ${plural(groupFiles, 'file')})`);
    for (const site of group) {
      files.add(site.filePath);
      out.push(`- ${siteLine(ctx, site, bare || holdsSecrets(ctx, memo, site.filePath))}${redefinedNote(cg, site, memberNames)}`);
      if (holders < caps.holders && site.owner && HOLDER_KINDS.has(site.owner.kind) && site.owner.id !== def.id) {
        const next = holderLine(ctx, memo, site.owner, caps.holderSites, files);
        if (next) { out.push(`  - ${next}`); holders++; }
      }
    }
    out.push('');
  }
  if (sited.length > listed.length) {
    cut = true;
    const rest = sited.slice(listed.length);
    const byFile = countByFile(rest);
    out.push(`+${plural(rest.length, 'more site')} in ${plural(byFile.size, 'file')}: ${[...byFile].slice(0, 12).map(([f, n]) => `\`${f}\` (${n})`).join(', ')}${byFile.size > 12 ? ', …' : ''}`, '');
  }

  // Imports and re-exports: where the name enters a file. The uses are above.
  const entries = production.filter((s) => s.relation === 'imports' || s.relation === 'exports');
  if (entries.length > 0) {
    const shownEntries = entries.slice(0, caps.sites);
    cut ||= entries.length > shownEntries.length;
    out.push(`**Imported or re-exported in** ${shownEntries.map((s) => `\`${s.filePath}${s.line > 0 ? `:${s.line}` : ''}\``).join(', ')}${entries.length > shownEntries.length ? `, +${entries.length - shownEntries.length} more` : ''}`, '');
  }

  // Test sites: where, compactly.
  if (tests.length > 0) {
    const byFile = new Map<string, ReferenceSite[]>();
    for (const s of tests) {
      const list = byFile.get(s.filePath) ?? [];
      list.push(s);
      byFile.set(s.filePath, list);
    }
    out.push(`**In tests** (${plural(tests.length, 'site')}, ${plural(byFile.size, 'file')})`);
    // Each test by name with its lines, in line order, while the answer has
    // room: "who calls X?" about a function only tests call is a list of them.
    let named = 0;
    for (const [filePath, sites] of [...byFile].sort(([a], [b]) => a.localeCompare(b)).slice(0, caps.testFiles)) {
      const byOwner = new Map<string, { owner: Node | null; lines: number[] }>();
      for (const s of [...sites].sort((a, b) => a.line - b.line)) {
        const key = s.owner && s.owner.kind !== 'file' ? s.owner.id : '';
        const entry = byOwner.get(key) ?? { owner: key ? s.owner : null, lines: [] };
        if (s.line > 0 && !entry.lines.includes(s.line)) entry.lines.push(s.line);
        byOwner.set(key, entry);
      }
      const entries = [...byOwner.values()];
      const shownEntries = entries.slice(0, Math.max(0, caps.testOwners - named));
      named += shownEntries.length;
      const lineList = (lines: number[]) =>
        `${lines.slice(0, MAX_LINES_PER_TEST).join(', ')}${lines.length > MAX_LINES_PER_TEST ? `, +${lines.length - MAX_LINES_PER_TEST} more` : ''}`;
      const shown = shownEntries
        .map((e) => (e.owner ? `\`${displayName(e.owner)}\`${e.lines.length > 0 ? ` (${lineList(e.lines)})` : ''}` : lineList(e.lines)))
        .filter(Boolean)
        .join(', ');
      const rest = entries.length - shownEntries.length;
      cut ||= rest > 0 || shownEntries.some((e) => e.lines.length > MAX_LINES_PER_TEST);
      const more = rest > 0 ? `${shown ? ', ' : ''}+${rest} more` : '';
      out.push(`- \`${filePath}\`${shown || more ? `: ${shown}${more}` : ''}`);
    }
    cut ||= byFile.size > caps.testFiles;
    if (byFile.size > caps.testFiles) out.push(`- +${plural(byFile.size - caps.testFiles, 'more file')}`);
    out.push('');
  } else if (usageSites.length > 0) {
    // No test names it: say whether tests reach it through its dependents.
    let note = memo.testNotes.get(def.id);
    if (note === undefined) {
      const dependents = [...new Map(usageSites.filter((s) => s.owner).map((s) => [s.owner!.id, s.owner!])).values()];
      note = dependents.length > 0 ? ctx.testsThroughCallers(dependents) : '';
      memo.testNotes.set(def.id, note);
    }
    if (note) out.push(`**Tests** — none refer to it directly; ${note}.`, '');
  }

  // Same-named references the resolver could not tie to a definition.
  if (refs.unlinked.length > 0) {
    renderUnlinked(ctx, def, refs.unlinked, refs.unlinkedTotal, caps.unlinked, out, files);
  }
  if (refs.otherSameName > 0) {
    out.push(`${plural(refs.otherSameName, 'other call')} of a method named \`${def.name}\` ${refs.otherSameName === 1 ? 'is' : 'are'} on a value of another or unknown type: not listed.`, '');
  }

  // What it calls.
  if (CALLABLE_KINDS.has(def.kind)) {
    let callees = memo.callees.get(def.id);
    if (!callees) {
      try { callees = cg.getCallSites(def.id, 'callees').filter((r) => !r.recursive); } catch { callees = []; }
      memo.callees.set(def.id, callees);
    }
    // The hooks it is registered on call it, not the other way round.
    const heard = callees.filter((r) => r.edges.every((e) => e.metadata?.access === 'listens to'));
    if (heard.length > 0) {
      out.push(`**Listens to** ${heard.slice(0, caps.callees).map((r) => {
        const registered = r.edges[0]!.metadata?.registeredAt;
        return `\`${r.node.name}\`${typeof registered === 'string' ? ` (registered at \`${registered}\`)` : ''}`;
      }).join(', ')}${heard.length > caps.callees ? `, +${heard.length - caps.callees} more` : ''}`, '');
      callees = callees.filter((r) => !heard.includes(r));
    }
    if (callees.length > 0) {
      out.push('**Calls**', ...callees.slice(0, caps.callees).map((r) => {
        const synth = ctx.synthNote(r.edges[0]!);
        return `- ${relatedLine(r.node)}${synth ? ` [${synth}]` : ''}${otherUses(cg, def, r)}`;
      }));
      if (callees.length > caps.callees) out.push(`- +${callees.length - caps.callees} more`);
      out.push('');
    }
  }
  return cut || refs.unlinkedTotal > Math.min(caps.unlinked, refs.unlinked.length);
}

/** For an option, a meta key or a table: who else reads or writes it, the other half of a flow through it. */
function otherUses(cg: GraphCall, def: Node, row: CallSiteRow): string {
  const own = row.edges[0]!.metadata;
  if (own?.synthesizedBy !== 'wp-data' || own.store === 'hook') return '';
  const others = [...new Map(cg.getIncomingEdges(row.node.id)
    .filter((e) => e.metadata?.synthesizedBy === 'wp-data' && e.source !== def.id)
    .map((e) => [e.source, e])).values()];
  const shown = others.slice(0, 4).flatMap((e) => {
    const node = cg.getNode(e.source);
    return node ? [`\`${displayName(node)}\` ${String(e.metadata?.access)}`] : [];
  });
  return shown.length === 0 ? '' : `; also ${shown.join(', ')}${others.length > 4 ? `, +${others.length - 4} more` : ''}`;
}

/** `name` `signature` — `file:line`: a related symbol without its source. */
function relatedLine(node: Node): string {
  const signature = node.signature && !isConfigLeafNode(node) ? node.signature.replace(/\s+/g, ' ') : '';
  const cut = signature.length > 140 ? `${signature.slice(0, 139)}…` : signature;
  return `\`${displayName(node)}\`${cut ? ` ${inlineCode(cut)}` : ''} (\`${node.filePath}:${node.startLine}\`)`;
}

function holdsSecrets(ctx: OneSymbolContext, memo: Memo, filePath: string): boolean {
  const held = (memo.secretFiles ??= new Map());
  let secret = held.get(filePath);
  if (secret === undefined) {
    try { secret = ctx.cg.getNodesInFile(filePath).some(isConfigLeafNode); } catch { secret = true; }
    held.set(filePath, secret);
  }
  return secret;
}

/** Unlinked mentions listed before "+N more". */
const MAX_MENTIONS_LISTED = 10;

/**
 * What the lists above cover. "These are all the places" is said only when
 * every place is listed and no other indexed line writes the name.
 */
function renderFooter(
  ctx: OneSymbolContext,
  def: Node,
  refs: SymbolReferences,
  cut: boolean,
  siblings: readonly Collected[],
  out: string[],
): void {
  const { tests, usageSites } = splitSites(refs, isTestSiteOf(ctx));
  const total = usageSites.length + tests.length;
  const name = `\`${def.name}\``;
  if (cut) {
    out.push(`> Not every place that refers to ${name} is listed above: search for the name for the rest.`, '');
    return;
  }
  const mentions = ctx.textMentions(def.name);
  const known = new Set<string>();
  for (const s of siblings) {
    for (const site of s.refs.sites) known.add(`${site.filePath}\0${site.line}`);
    for (const r of s.refs.unlinked) known.add(`${r.filePath ?? ''}\0${r.line}`);
    // Registered in another file than the listener's.
    for (const site of s.refs.sites) known.add(String(site.edge?.metadata?.registeredAt ?? '').replace(/:(?=\d+$)/, '\0'));
  }
  const members = memberUses(ctx.cg, def);
  for (const line of members.lines) known.add(line);
  const copied = new Set(testCopies(ctx, siblings.map((s) => s.def)).map((n) => n.filePath));
  const through = [...members.counts].sort((a, b) => b[1] - a[1]);
  const memberPart = through.length === 0 ? '' : ` Its members are used on ${plural(members.lines.size, 'line')}: ${
    through.slice(0, 12).map(([member, n]) => `\`${member}\` ${n}`).join(', ')}${through.length > 12 ? `, +${through.length - 12} more members` : ''}. Ask for \`${def.name}.<member>\` to get them.`;
  // A comment about it is no use of it, and a line inside a definition or a
  // listed caller is one the reader is already pointed at.
  const listed = siblings.flatMap((s) => [s.def, ...s.refs.sites.map((site) => site.owner)])
    .filter((n): n is Node => n !== null && n.kind !== 'file' && n.kind !== 'module');
  // Another language's code (`m.get(` for a PHP `get`) is another name; its strings may name this one.
  // A page's scripts are JavaScript, whatever the page is written in.
  const family = [...languageFamily(def.language)];
  if (family.includes('javascript')) family.push('html', ...(ctx.cg.getNodesByName(def.name).some((n) => n.language === 'php') ? [] : ['php']));
  // A method's name alone (`.add(`) is written for every other type's method too.
  const own = memberContainer(ctx.cg, def);
  const names = (h: TextMentions['hits'][number]): boolean =>
    own === null || h.quoted || receiverIsLike(own, ctx.readLines(h.filePath)?.[h.line - 1] ?? '', def.name);
  const others = mentions.hits.filter((h) => !h.comment && (h.quoted || family.includes(h.language)) && !known.has(`${h.filePath}\0${h.line}`) && !copied.has(h.filePath)
    && !listed.some((n) => n.filePath === h.filePath && n.startLine <= h.line && h.line <= (n.endLine ?? n.startLine)) && names(h));
  const unlinkedPart = refs.unlinkedTotal > 0 ? ', plus the same-named references it could not tie to a definition' : '';
  const elsewhere = others.length === 0 ? '' : ` The name is also written on these lines, with no link in the index (a string, or code it could not tie): ${
    others.slice(0, MAX_MENTIONS_LISTED).map((h) => `\`${h.filePath}:${h.line}\`${
      // Raw SQL is the one way to see who writes a table.
      def.language === 'sql' || def.language === 'prisma' ? ` ${inlineCode(siteText(ctx.readLines(h.filePath), h.line) ?? '')}` : ''}`).join(', ')}${
    others.length > MAX_MENTIONS_LISTED ? `, +${others.length - MAX_MENTIONS_LISTED} more` : ''}.`;
  const unsearched = mentions.searched ? '' : ' Not every indexed file was searched for other mentions of the name.';
  const complete = others.length === 0 && mentions.searched;
  const held = total === 0
    ? refs.unlinkedTotal > 0 ? `No reference to ${name} is linked to this definition; the ones it could not tie to one are listed above.`
      : through.length > 0 ? `Nothing refers to ${name} but through its members.`
      : others.length > 0 || refs.otherSameName > 0 ? `The index links nothing to ${name}.`
      : `The index holds no reference to ${name} anywhere in the code.`
    : total === 1
      ? `This is the one place the index ${complete ? 'holds that refers to' : 'links to'} ${name}, with its line${unlinkedPart}.`
      : complete
        ? `These are all ${total} places the index holds that refer to ${name}, each with its line${unlinkedPart}.`
        : `These are the ${total} places the index links to ${name}, each with its line${unlinkedPart}.`;
  const advice = complete && total > 0 && refs.otherSameName === 0 ? ` Treat this as the grep for the name and a Read of ${total === 1 ? 'the' : 'every'} site.` : '';
  out.push(`> ${held}${advice}${memberPart}${elsewhere}${unsearched}`, '');
}

/**
 * For a subclass or implementer: the members it defines that the definition
 * also has — what a change to those members reaches. Empty for other sites.
 */
function redefinedNote(cg: GraphCall, site: ReferenceSite, memberNames: ReadonlySet<string>): string {
  if (memberNames.size === 0 || !site.owner) return '';
  if (site.relation !== 'extends' && site.relation !== 'implements') return '';
  let shared: string[] = [];
  try {
    shared = [...new Set(cg.getChildren(site.owner.id).map((c) => c.name))].filter((n) => memberNames.has(n));
  } catch { /* none */ }
  if (shared.length === 0) return '';
  const shown = shared.slice(0, 10).map((n) => `\`${n}\``).join(', ');
  return ` — also defines ${shown}${shared.length > 10 ? `, +${shared.length - 10} more` : ''}`;
}

/** `ModelAdmin._changeform_view` — `options.py:2070`: `if to_field and not …` */
function siteLine(ctx: OneSymbolContext, site: ReferenceSite, bare = false): string {
  const where = `\`${site.filePath}${site.line > 0 ? `:${site.line}` : site.owner ? `:${site.owner.startLine}` : ''}\``;
  const who = site.owner ? `\`${displayName(site.owner)}\` — ` : '';
  const text = !bare && site.line > 0 ? siteText(ctx.readLines(site.filePath), site.line) : null;
  const synth = site.edge ? ctx.synthNote(site.edge) : null;
  return `${who}${where}${text ? `: ${inlineCode(text)}` : ''}${synth ? ` [${synth}]` : ''}`;
}

/**
 * One more hop for a value that holds the definition (`var Query = queryBinding{}`):
 * who uses that value. Null when nothing does.
 */
function holderLine(ctx: OneSymbolContext, memo: Memo, holder: Node, cap: number, files: Set<string>): string | null {
  let refs = memo.holders.get(holder.id);
  if (refs === undefined) {
    try {
      refs = collectReferenceSites(ctx.cg, holder, { readLines: ctx.readLines, unlinkedLimit: 0, maxScannedFiles: 20 });
    } catch {
      refs = null;
    }
    memo.holders.set(holder.id, refs);
  }
  if (!refs) return null;
  const uses = refs.sites.filter((s) => s.relation !== 'imports' && s.relation !== 'exports' && s.owner?.id !== holder.id);
  if (uses.length === 0) return null;
  const isTestSite = (s: ReferenceSite) => (s.owner ? ctx.isTest(s.owner) : isTestPath(s.filePath));
  const production = uses.filter((s) => !isTestSite(s));
  const testCount = uses.length - production.length;
  const shownUses = production.slice(0, cap).map((s) => {
    files.add(s.filePath);
    return `${s.owner ? `\`${displayName(s.owner)}\` ` : ''}(\`${s.filePath}${s.line > 0 ? `:${s.line}` : ''}\`)`;
  });
  const more = production.length > cap ? `, +${production.length - cap} more` : '';
  const testPart = testCount > 0 ? `${shownUses.length > 0 ? '; ' : ''}${plural(testCount, 'site')} in tests` : '';
  return `\`${holder.name}\` is used by ${shownUses.join(', ')}${more}${testPart}`;
}

function renderUnlinked(
  ctx: OneSymbolContext,
  def: Node,
  unlinked: readonly UnresolvedReference[],
  total: number,
  cap: number,
  out: string[],
  files: Set<string>,
): void {
  const owners = ctx.cg.getNodesByIds([...new Set(unlinked.map((r) => r.fromNodeId))]);
  let member = false;
  try { member = memberContainer(ctx.cg, def) !== null; } catch { /* top-level */ }
  out.push(`**Other \`${def.name}\` references the index could not tie to a definition** (${total})${member
    ? ' — called on a value whose type it could not work out (an interface, a parameter, another type), so each may or may not reach this one:'
    : ':'}`);
  for (const r of unlinked.slice(0, cap)) {
    const owner = owners.get(r.fromNodeId);
    const filePath = r.filePath ?? owner?.filePath ?? '';
    files.add(filePath);
    const text = siteText(ctx.readLines(filePath), r.line);
    const who = owner && owner.kind !== 'file' ? `\`${displayName(owner)}\` — ` : '';
    out.push(`- ${who}\`${filePath}:${r.line}\`${text ? `: ${inlineCode(text)}` : ''}`);
  }
  if (total > Math.min(cap, unlinked.length)) out.push(`- +${total - Math.min(cap, unlinked.length)} more`);
  out.push('');
}

function countByFile(sites: readonly ReferenceSite[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const s of sites) counts.set(s.filePath, (counts.get(s.filePath) ?? 0) + 1);
  return counts;
}

/**
 * The definition's source, line-numbered: all of it when it fits `budget`. A
 * short definition (a constant, one line) brings two lines either side; a long
 * function is cut with a note naming the explore query for the rest; a class
 * too big for the budget shows its head and a member list.
 */
function definitionSource(
  ctx: OneSymbolContext,
  def: Node,
  lines: readonly string[],
  budget: number,
  maxMembers: number,
  focusLines: readonly number[] = [],
): { text: string; note: string | null; cut: boolean; shownFrom: number; shownTo: number } {
  const end = Math.min(def.endLine ?? def.startLine, lines.length);
  const start = Math.max(1, Math.min(def.startLine, end));
  const numbered = (from: number, to: number) => {
    const rows: string[] = [];
    for (let ln = from; ln <= to; ln++) rows.push(`${ln}\t${lines[ln - 1] ?? ''}`);
    return rows.join('\n');
  };
  if (end - start <= 2) {
    const from = Math.max(1, start - 2);
    const to = Math.min(lines.length, end + 2);
    return { text: numbered(from, to), note: null, cut: false, shownFrom: from, shownTo: to };
  }
  const whole = numbered(start, end);
  if (whole.length <= budget) return { text: whole, note: null, cut: false, shownFrom: start, shownTo: end };

  if (MEMBER_CONTAINER_KINDS.has(def.kind) || def.kind === 'module' || def.kind === 'namespace') {
    let children: Node[] = [];
    try {
      children = ctx.cg.getChildren(def.id)
        .filter((c) => c.kind !== 'import' && c.kind !== 'export')
        .sort((a, b) => a.startLine - b.startLine);
    } catch { /* none */ }
    if (children.length > 0) {
      const headEnd = Math.max(start, Math.min(end, children[0]!.startLine - 1, start + 15));
      const head = numbered(start, headEnd);
      const memberLines = children.slice(0, maxMembers).map((c) =>
        `- \`${c.name}\` (${c.kind.replace(/_/g, ' ')}) :${c.startLine}${c.signature ? ` — ${inlineCode(c.signature.length > 140 ? `${c.signature.slice(0, 139)}…` : c.signature)}` : ''}`);
      const more = children.length > maxMembers ? `\n- +${children.length - maxMembers} more members` : '';
      const note = `\n**Members** (${children.length}) — the body is ${end - start + 1} lines; graphcall_explore \`${def.name}.<member>\` returns a member's source, or \`${def.filePath}:<from>-<to>\` a span:\n${memberLines.join('\n')}${more}`;
      return { text: head, note, cut: false, shownFrom: start, shownTo: headEnd };
    }
  }
  // A long body: as many lines as fit, then — inside the block, where the
  // body stops — the explore query that returns the rest. Lines where it calls
  // another symbol of the answer (`focusLines`) keep a window of their own.
  const rowSize = (ln: number) => `${ln}\t${lines[ln - 1] ?? ''}`.length + 1;
  const focus = focusLines.filter((l) => l > start && l <= end).sort((a, b) => a - b);
  const headBudget = focus.length > 0 ? budget * 0.65 : budget;
  let to = start;
  let size = 0;
  for (let ln = start; ln <= end; ln++) {
    if (size + rowSize(ln) > headBudget && ln > start) break;
    size += rowSize(ln);
    to = ln;
  }
  const blocks = [numbered(start, to)];
  let last = to;
  for (const line of focus) {
    const from = Math.max(last + 1, line - 3);
    const until = Math.min(end, line + 3);
    if (from > until) continue;
    let cost = 0;
    for (let ln = from; ln <= until; ln++) cost += rowSize(ln);
    if (size + cost > budget) break;
    size += cost;
    if (from > last + 1) blocks.push(ctx.elidedNote(def.filePath, def.name, last + 1, from - 1).replace(/^\n/, ''));
    blocks.push(numbered(from, until));
    last = until;
  }
  const rest = last < end ? ctx.elidedNote(def.filePath, def.name, last + 1, end) : '';
  return { text: blocks.join('\n') + rest, note: null, cut: to < end, shownFrom: start, shownTo: to };
}

/** A body given less than this, and not all of it, is listed instead of shown. */
const MIN_BODY_CHARS = 300;
/** Room set aside around a body for its fence and, when cut, the note saying so. */
const CUT_NOTE_CHARS = 100;
/** What callers and callees keep when a named body has to be cut anyway. */
const DEPENDENTS_FLOOR_CHARS = 1200;

/**
 * The answer for a query that names several symbols: every named definition,
 * whole when it fits, then each one's callers and callees as one line each.
 *
 * Short bodies are funded first, so a long function named beside two short ones
 * is the one that gets cut; one that gets no room at all is listed with its
 * signature and line range, and said to be. `bridges` are symbols on the call
 * path between the named ones: their source is part of the flow asked about.
 * Null when a file changed on disk since indexing.
 */
export function renderNamedAnswer(
  ctx: OneSymbolContext,
  defs: readonly Node[],
  bridges: readonly Node[],
): OneSymbolAnswer | null {
  const all = [...defs, ...bridges];
  if (all.some((d) => ctx.readLines(d.filePath) === null)) return null;
  const refs = new Map(defs.map((def) => [def.id, collectReferenceSites(ctx.cg, def, {
    readLines: ctx.readLines,
    unlinkedLimit: FULL_CAPS.unlinked,
    maxScannedFiles: 200,
  })]));
  const ids = new Set(all.map((d) => d.id));
  const focus = new Map(all.map((def) => [def.id, ctx.cg.getOutgoingEdges(def.id)
    .filter((e) => e.target !== def.id && ids.has(e.target) && typeof e.line === 'number')
    .map((e) => e.line!)]));
  const sizes = all.map((def) => {
    const lines = ctx.readLines(def.filePath)!;
    let size = 0;
    for (let ln = def.startLine; ln <= Math.min(def.endLine ?? def.startLine, lines.length); ln++) {
      size += `${ln}\t${lines[ln - 1] ?? ''}`.length + 1;
    }
    return size;
  });
  const memo: Memo = { holders: new Map(), testNotes: new Map(), callees: new Map() };

  // `listed`: how many definitions get their callers and callees.
  const compose = (caps: Caps, budgets: readonly number[], listed = defs.length): OneSymbolAnswer => {
    const out: string[] = [];
    const shown: OneSymbolAnswer['shown'] = [];
    const files = new Set<string>();
    all.forEach((def, i) => {
      const own = refs.get(def.id) ?? null;
      const end = def.endLine ?? def.startLine;
      const within = shown.find((s) => s.filePath === def.filePath && s.start <= def.startLine && end <= s.end);
      if (within) {
        out.push(`**\`${displayName(def)}\`** — in the block above (\`${def.filePath}:${def.startLine}-${end}\`).`, '');
      } else if (budgets[i]! < Math.min(MIN_BODY_CHARS, sizes[i]!)) {
        files.add(def.filePath);
        out.push(`- ${relatedLine(def)} — body not shown (${end - def.startLine + 1} lines); graphcall_explore \`${def.filePath}:${def.startLine}-${end}\` returns it.`, '');
      } else {
        renderBody(ctx, def, own, budgets[i]!, caps.members, out, shown, files, focus.get(def.id), all.length > 1);
      }
    });
    for (const def of defs.slice(0, listed)) {
      const own = refs.get(def.id)!;
      const section: string[] = [];
      renderDependents(ctx, memo, def, own, caps, section, files);
      if (section.length === 0) continue;
      out.push(`**Around \`${displayName(def)}\`** (\`${def.filePath}:${def.startLine}\`)`, '', ...section);
    }
    if (listed > 0 && listed < defs.length) {
      out.push(`> Callers and callees of ${defs.slice(listed).map((d) => `\`${d.name}\``).join(', ')} did not fit: graphcall_explore one of these names alone for them.`);
    }
    return { text: out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd(), shown, files: [...files] };
  };

  const max = ctx.maxChars;
  const none = all.map(() => 0);
  const whole = sizes.reduce((sum, size) => sum + size + CUT_NOTE_CHARS, 0);
  let caps = defs.length > 1 ? halve(FULL_CAPS) : FULL_CAPS;
  let head = 0;
  let rest = 0;
  // Shorter lists first: what depends on a definition never costs its source.
  for (let shrunk = 0; ; shrunk++) {
    head = compose(caps, none, 0).text.length;
    rest = compose(caps, none).text.length - head;
    if (shrunk >= 3 || head + rest + whole <= max) break;
    caps = halve(caps);
  }
  // When the bodies fit, the lists take what is left; when one has to be cut
  // whatever happens, the lists keep a few lines.
  const kept = head + whole <= max ? Math.min(rest, max - head - whole) : Math.min(rest, DEPENDENTS_FLOOR_CHARS);
  let room = max - head - kept;
  for (let attempt = 0; ; attempt++) {
    // Shared out smallest first, so every short body is whole before a long one is cut.
    const budgets = all.map(() => 0);
    let left = room;
    [...sizes.keys()].sort((a, b) => sizes[a]! - sizes[b]!).forEach((i, done) => {
      const share = Math.floor(left / (all.length - done)) - CUT_NOTE_CHARS;
      budgets[i] = Math.max(0, Math.min(sizes[i]!, share));
      left -= budgets[i]! + CUT_NOTE_CHARS;
    });
    const over = compose(caps, budgets, 0).text.length - max;
    if (over > 0 && attempt < 3) {
      room -= over;
      continue;
    }
    // Bodies come first: what doesn't fit is whole lists, and they are named.
    let answer = compose(caps, budgets);
    for (let listed = defs.length - 1; listed > 0 && answer.text.length > max; listed--) {
      answer = compose(caps, budgets, listed);
    }
    if (answer.text.length > max) {
      const note = `\n\n> Callers and callees did not fit: graphcall_explore one name alone for them.`;
      answer = compose(caps, budgets, 0);
      if (answer.text.length + note.length <= max) answer.text += note;
      else if (answer.text.length > max) answer.text = cutAtLine(answer.text, max);
    }
    return answer;
  }
}
