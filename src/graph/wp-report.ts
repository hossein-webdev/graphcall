/**
 * `graphcall wp-report`: WordPress things worth a second look. Every row is a
 * candidate, not a verdict: WordPress calls code by names the source need not
 * contain.
 */
import fs from 'fs';
import type GraphCall from '../index';
import { isTestFile } from '../search/query-utils';
import { sourceStandsInForWordPress } from '../resolution/wordpress-stand-ins';
import { DISPATCH, PHP_FILE, REGISTER, callRe, codeCalls, restEndpoints } from '../resolution/frameworks/wordpress';
import { stripCommentsForRegex } from '../resolution/strip-comments';
import { argumentsAt } from '../resolution/call-arguments';
import { makeLineAt } from '../resolution/synth-utils';
import { literal } from '../resolution/wordpress-synthesizer';
import { lexicalPathWithinRoot } from '../utils';
import { buildDeadCodeReport, isVendoredPath } from './dead-code';

export interface WpFinding {
  name: string;
  file: string;
  line: number;
}

export interface WpReport {
  /** Functions and methods no edge reaches, after the dead-code rules. */
  unreferenced: WpFinding[];
  /** `add_action` / `add_filter` on the project's own hook that nothing fires. */
  unfiredHooks: WpFinding[];
  /** `do_action` of the project's own hook with no listener in the project. */
  unheardHooks: WpFinding[];
  openRoutes: Array<WpFinding & {
    reason: 'no permission_callback' | '__return_true';
    /** The callback itself checks a token, nonce or capability. */
    checksAccess: boolean;
    /** No file of the project writes this file's name, so it may never be loaded. */
    notIncluded: boolean;
  }>;
  /** The prefixes a hook name must start with to count as the project's own. */
  ownPrefixes: string[];
  /** False without a prefix: the two hook lists are then empty because nothing was checked. */
  hooksChecked: boolean;
  /** The plugin and theme folders looked at; empty when none was found and the whole project was. */
  wordpressRoots: string[];
  notChecked: {
    /** `do_action($hook)`: may fire any hook listed as unfired. */
    dynamicDispatches: number;
    /** REST options built at run time. */
    unreadableRoutes: number;
    /** Unreferenced functions left out because nothing reaches their file. */
    unreachableFiles: number;
  };
}

/** First words that belong to WordPress, its big plugins, or ordinary verbs: never "your own". */
const SHARED_PREFIXES = new Set(
  ('wp woocommerce wc elementor acf the admin rest manage plugin plugins theme widget widgets user post comment term page ' +
    'home doing site network current is has body http number ' +
    'get set pre save add update delete edit create before after init load register enqueue template option is on do ' +
    'render handle maybe print display check format send filter action').split(' '),
);
/** Hooks core builds from a post type or taxonomy name: `demo_book_row_actions`. */
const CORE_SUFFIX = /_(?:row_actions|add_form|pre_add_form|add_form_fields|edit_form|edit_form_fields|rewrite_rules|custom_column|sortable_columns|posts_columns)$/;

/** A file WordPress runs: it registers something, or guards against being opened directly. */
const RUN_BY_WORDPRESS = /\b(?:add_action|add_filter|add_shortcode|register_rest_route|register_\w+_hook)\s*\(|\bABSPATH\b/;

/** A check a callback can make on its own when its route is public. */
const ACCESS_CHECK = /\b(?:hash_equals|wp_verify_nonce|check_ajax_referer|current_user_can)\s*\(/;

/** The line that makes a file a plugin's main file, or a style.css a theme's. */
const PLUGIN_HEADER = /^(?:[ \t]*<\?php)?[ \t/*#@]*Plugin Name:/im;
const THEME_HEADER = /^[ \t/*#@]*Theme Name:/im;
const WP_CONTENT = /^(?:.*?\/)??wp-content\/(?:mu-plugins|plugins|themes)(?=\/)/;

/** Files WordPress loads by their name. */
const LOADED_BY_NAME = /(?:^|\/)(?:functions|uninstall)\.php$/;

/** Whether the function or method a REST `callback` names, or the closure it is, checks access. */
function checksAccess(cg: GraphCall, sources: ReadonlyMap<string, string>, callback: string, file: string): boolean {
  if (/^(?:static\s+)?(?:function|fn)\b/.test(callback)) return ACCESS_CHECK.test(callback);
  const name = /(\w+)['"]\s*(?:,\s*)?[\])]?$/.exec(callback)?.[1];
  if (!name) return false;
  const found = cg.getNodesByName(name).filter((n) => n.kind === 'function' || n.kind === 'method');
  const here = found.filter((n) => n.filePath === file);
  return (here.length ? here : found).some((n) =>
    ACCESS_CHECK.test((sources.get(n.filePath) ?? '').split('\n').slice(n.startLine - 1, n.endLine).join('\n')));
}

/** Whether nothing shows that `file` is ever loaded. */
function isNotIncluded(root: string, sources: ReadonlyMap<string, string>, file: string): boolean {
  if (LOADED_BY_NAME.test(file)) return false;
  // An autoloader includes class files by a name it builds.
  const declaresClass = /^\s*(?:final\s+|abstract\s+)?(?:class|interface|trait)\s+\w/m.test(sources.get(file) ?? '');
  if (declaresClass && [...sources.values()].some((source) => source.includes('spl_autoload_register'))) return false;
  const base = file.slice(file.lastIndexOf('/') + 1).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const written = new RegExp(`['"/]${base}['"]`);
  if ([...sources].some(([other, source]) => other !== file && written.test(source))) return false;
  const absolute = lexicalPathWithinRoot(root, file);
  // A plugin's main file is loaded for its header.
  return !!absolute && !PLUGIN_HEADER.test(fs.readFileSync(absolute, 'utf8'));
}

/** The start of a file, where WordPress looks for a header; '' when unreadable. */
function head(root: string, file: string): string {
  const absolute = lexicalPathWithinRoot(root, file);
  try {
    return absolute ? fs.readFileSync(absolute, 'utf8').slice(0, 8192) : '';
  } catch {
    return '';
  }
}

/** The folders of the project's plugins and themes; `''` is the project root itself. */
function wordpressRoots(root: string, files: Iterable<string>): string[] {
  const roots = new Set<string>();
  const dirs = new Set<string>();
  const folder = (file: string): string => file.slice(0, Math.max(0, file.lastIndexOf('/')));
  for (const file of files) {
    const content = WP_CONTENT.exec(file)?.[0];
    if (content) roots.add(content);
    if (PLUGIN_HEADER.test(head(root, file))) roots.add(folder(file));
    for (let dir = folder(file); !dirs.has(dir); dir = folder(dir)) dirs.add(dir);
  }
  for (const dir of dirs) {
    if (THEME_HEADER.test(head(root, dir ? `${dir}/style.css` : 'style.css'))) roots.add(dir);
  }
  return [...roots].sort();
}

/** Calls whose hook-name argument does not fire the hook. */
const MENTIONS = callRe('add_action|add_filter|remove_action|remove_filter|has_action|has_filter|did_action|doing_action');

const firstWord = (name: string): string => name.toLowerCase().split(/[_/.:\\-]/)[0]!;

/** The literal text a run-time hook name starts with; '' when it starts with a variable. */
const literalStart = (arg: string): string => /^(['"])([^'"{$]*)/.exec(arg)?.[2] ?? '';

/** Prefixes the project names its own things with: its namespaces, or two or more functions and classes. */
function ownPrefixes(cg: GraphCall, sources: ReadonlyMap<string, string>): Set<string> {
  const counts = new Map<string, number>();
  for (const node of [...cg.getNodesByKind('function'), ...cg.getNodesByKind('class')]) {
    if (!sources.has(node.filePath) || !node.name.includes('_') || node.name.startsWith('{')) continue;
    const word = firstWord(node.name);
    counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  for (const safe of sources.values()) {
    for (const m of safe.matchAll(/^\s*(?:<\?php\s+)?namespace\s+(\w+)/gm)) {
      const word = m[1]!.toLowerCase();
      counts.set(word, Math.max(counts.get(word) ?? 0, 2));
    }
  }
  // A two-letter word is a prefix only when much of the code carries it.
  const enough = (word: string, n: number): boolean => (word.length >= 3 ? n >= 2 : word.length === 2 && n >= 10);
  return new Set([...counts].filter(([word, n]) => enough(word, n) && !SHARED_PREFIXES.has(word)).map(([word]) => word));
}

/** Whether `hook` starts with `prefix` as a whole word: `ab` takes `ab_x`, not `abc_x`. */
const hasPrefix = (hook: string, prefix: string): boolean => {
  const h = hook.toLowerCase();
  return h === prefix || (h.startsWith(prefix) && /[_/.:\\-]/.test(prefix.slice(-1) + h[prefix.length]));
};

export interface WpReportOptions {
  /** The project's own hook prefixes, in place of the ones read from its names. */
  prefixes?: string[];
  /** List only findings in this folder or file, relative to the project; hooks still match project-wide. */
  within?: string;
}

export function buildWpReport(cg: GraphCall, options: WpReportOptions = {}): WpReport {
  const root = cg.getProjectRoot();
  // Comment-stripped PHP the project owns; `all` adds tests and vendored code, which can fire a hook.
  const all = new Map<string, string>();
  for (const { path } of cg.getFiles()) {
    const absolute = PHP_FILE.test(path) ? lexicalPathWithinRoot(root, path) : null;
    if (!absolute) continue;
    try {
      all.set(path, stripCommentsForRegex(fs.readFileSync(absolute, 'utf8'), 'php'));
    } catch {
      // Gone since it was indexed.
    }
  }
  const code = [...all].filter(([path]) => !isTestFile(path) && !isVendoredPath(path) && !sourceStandsInForWordPress(path, all.get(path)!));
  // A repository can hold another app beside the plugin; only WordPress code is judged.
  const roots = wordpressRoots(root, code.map(([path]) => path));
  const inWordPress = (file: string): boolean => !roots.length || roots.some((dir) => !dir || file.startsWith(`${dir}/`));
  const own = new Map(code.filter(([path]) => inWordPress(path)));
  const given = (options.prefixes ?? []).map((p) => p.trim().toLowerCase()).filter(Boolean);
  const prefixes = given.length ? given : [...ownPrefixes(cg, own)];
  const isOwn = (hook: string): boolean => prefixes.some((p) => hasPrefix(hook, p)) && !CORE_SUFFIX.test(hook);

  /** Times each quoted word is written, less the times it only registers or asks about a hook. */
  const written = new Map<string, number>();
  const count = (word: string, by: number): void => void written.set(word, (written.get(word) ?? 0) + by);
  const registered = new Map<string, WpFinding>();
  const fired = new Map<string, WpFinding>();
  const dynamicFired: string[] = [];
  const dynamicRegistered: string[] = [];
  const openRoutes: WpReport['openRoutes'] = [];
  let dynamicDispatches = 0;
  let unreadableRoutes = 0;

  for (const [file, safe] of all) {
    const mine = own.has(file);
    const lineOf = makeLineAt(safe, 1);
    for (const m of safe.matchAll(/(['"])([\w/.:-]+)\1/g)) count(m[2]!, 1);
    const firstArg = (m: RegExpMatchArray): string => argumentsAt(safe, m.index! + m[0].length - 1)?.[0] ?? '';
    for (const m of safe.matchAll(MENTIONS)) {
      const hook = literal(firstArg(m));
      if (hook) count(hook, -1);
    }
    for (const m of codeCalls(safe, REGISTER)) {
      const arg = firstArg(m);
      const hook = literal(arg);
      if (hook === null) dynamicRegistered.push(literalStart(arg));
      else if (!registered.has(hook) && mine) registered.set(hook, { name: hook, file, line: lineOf(m.index!) });
      else if (!registered.has(hook)) registered.set(hook, { name: hook, file: '', line: 0 });
    }
    for (const m of codeCalls(safe, DISPATCH)) {
      const arg = firstArg(m);
      const hook = literal(arg);
      if (hook === null) {
        const start = literalStart(arg);
        if (start) dynamicFired.push(start);
        else dynamicDispatches++;
      } else if (mine && m[0].startsWith('do_action') && !fired.has(hook)) {
        fired.set(hook, { name: hook, file, line: lineOf(m.index!) });
      }
    }
    if (!mine) continue;
    for (const { line, namespace, route, values } of restEndpoints(safe)) {
      const permission = values?.get('permission_callback');
      const reason = permission === undefined ? 'no permission_callback' : /^['"]__return_true['"]$/.test(permission) ? '__return_true' : null;
      if (!values) unreadableRoutes++;
      else if (reason) {
        openRoutes.push({
          name: `${literal(namespace) ?? namespace} ${literal(route) ?? route}`,
          file,
          line,
          reason,
          checksAccess: checksAccess(cg, all, values.get('callback')!, file),
          notIncluded: isNotIncluded(root, all, file),
        });
      }
    }
  }

  const startsWithAny = (hook: string, starts: string[]): boolean => starts.some((s) => s && hook.startsWith(s));
  const unfiredHooks = [...registered.values()].filter(
    ({ name, file }) => file && isOwn(name) && (written.get(name) ?? 0) <= 0 && !startsWithAny(name, dynamicFired),
  );
  const unheardHooks = [...fired.values()].filter(
    ({ name }) => isOwn(name) && !registered.has(name) && !startsWithAny(name, dynamicRegistered),
  );

  const loadedFiles = new Set([...own].filter(([, safe]) => RUN_BY_WORDPRESS.test(safe)).map(([path]) => path));
  const dead = buildDeadCodeReport(cg, { kinds: ['function', 'method'], includeExported: true, limit: Number.MAX_SAFE_INTEGER, loadedFiles });
  const unreferenced = dead.entries
    .filter(({ node }) => node.language === 'php' && inWordPress(node.filePath))
    .map(({ node }) => ({ name: node.qualifiedName.split('::').slice(-2).join('::'), file: node.filePath, line: node.startLine }));

  const byPlace = (a: WpFinding, b: WpFinding): number => a.file.localeCompare(b.file) || a.line - b.line;
  const { within } = options;
  const listed = <T extends WpFinding>(rows: T[]): T[] =>
    rows.filter((r) => !within || r.file === within || r.file.startsWith(`${within}/`)).sort(byPlace);
  return {
    unreferenced: listed(unreferenced),
    unfiredHooks: listed(unfiredHooks),
    unheardHooks: listed(unheardHooks),
    // One row per route, file, line and reason: two methods would print the same line twice.
    // Where their callbacks differ, "checks access" holds only if each of them does.
    openRoutes: listed([...openRoutes.reduce((rows, row) => {
      const key = [row.name, row.file, row.line, row.reason].join('\0');
      const same = rows.get(key);
      return rows.set(key, same ? { ...same, checksAccess: same.checksAccess && row.checksAccess } : row);
    }, new Map<string, WpReport['openRoutes'][number]>()).values()]),
    ownPrefixes: [...prefixes].sort(),
    hooksChecked: prefixes.length > 0,
    wordpressRoots: roots,
    notChecked: { dynamicDispatches, unreadableRoutes, unreachableFiles: dead.excluded.unreachableFile },
  };
}
