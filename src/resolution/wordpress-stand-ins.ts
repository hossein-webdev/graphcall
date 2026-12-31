/**
 * Test scripts of a WordPress plugin that run without WordPress define what
 * they need of it (`function get_option(…)`, `class WP_Error`), and often a
 * short copy of the plugin's own classes beside it. Such a script need not be
 * in a `tests/` folder. No plugin file defines these: a second definition is a
 * fatal error under WordPress.
 */
import type { Node } from '../types';
import { isTestPath } from '../search/query-utils';

/**
 * Names in WordPress since before any polyfill was needed. `add_action` and
 * `esc_html` are left out: another PHP system may have its own.
 */
const FUNCTIONS = `get_option|update_option|sanitize_text_field|is_wp_error|current_user_can|plugin_dir_path|register_rest_route|wp_remote_get|wp_remote_post|wp_verify_nonce|check_ajax_referer|home_url|admin_url|add_shortcode|get_post_meta|update_post_meta|wp_unslash|wp_json_encode|get_transient|set_transient|wp_send_json_success|wp_enqueue_script|wp_schedule_event|wc_get_product|wc_get_order`;
const CLASSES = 'WP_Error|wpdb|WP_REST_Request|WP_REST_Response|WP_Post|WP_Query|WP_User|WC_Product|WC_Order';

const DEFINED_FUNCTION = new RegExp(`^(?:${FUNCTIONS})$`);
const DEFINED_CLASS = new RegExp(`^(?:${CLASSES})$`);
const WRITTEN = new RegExp(String.raw`^\s*(?:if\s*\([^\n]*\)\s*:?\s*\{?\s*)?(?:function\s+&?(?:${FUNCTIONS})\s*\(|(?:final\s+)?class\s+(?:${CLASSES})\b)`, 'm');
/** The systems that do define them. */
const THEIR_OWN = /(?:^|\/)(?:wp-(?:includes|admin)|woocommerce)\//;

/** Whether the file these are the nodes of stands in for WordPress. */
export const standsInForWordPress = (filePath: string, nodes: readonly Node[]): boolean =>
  filePath.endsWith('.php') && !THEIR_OWN.test(filePath)
  && nodes.some((n) => (n.kind === 'function' && DEFINED_FUNCTION.test(n.name)) || (n.kind === 'class' && DEFINED_CLASS.test(n.name)));

/** The same, read from the file's text. */
export const sourceStandsInForWordPress = (filePath: string, source: string): boolean =>
  filePath.endsWith('.php') && !THEIR_OWN.test(filePath) && WRITTEN.test(source);

/** {@link standsInForWordPress} by path, each file asked about once. */
export function standInFiles(nodesInFile: (filePath: string) => readonly Node[]): (filePath: string) => boolean {
  const known = new Map<string, boolean>();
  return (filePath) => {
    let answer = known.get(filePath);
    if (answer === undefined) known.set(filePath, (answer = standsInForWordPress(filePath, nodesInFile(filePath))));
    return answer;
  };
}

/** `test-orders.php`, WordPress's own name for a test, wherever it is kept. */
export const isPhpTestFile = (filePath: string): boolean =>
  filePath.endsWith('.php') && (isTestPath(filePath) || /(?:^|\/)(?:test[-_][^/]*|[^/]*[-_]test)\.php$/.test(filePath));

/** Tells a plugin's own definition from the copies its test scripts make of it. */
export interface OwnDefinitions {
  isCopy(filePath: string): boolean;
  /** The one of several definitions of a name that is no copy; null when that is not one. */
  pick(found: readonly Node[]): Node | null;
}

/** A copy is in a stand-in, in a test, or in a folder half of which is tests (`fakes.php` beside them). */
export function ownDefinitions(standsIn: (filePath: string) => boolean, allFiles: () => readonly string[]): OwnDefinitions {
  const folderOf = (filePath: string): string => filePath.slice(0, filePath.lastIndexOf('/') + 1);
  const isTest = (filePath: string): boolean => isPhpTestFile(filePath) || standsIn(filePath);
  let folders: Map<string, string[]> | null = null;
  const verdicts = new Map<string, boolean>();
  const besideTests = (filePath: string): boolean => {
    if (!folders) {
      folders = new Map();
      for (const file of allFiles()) {
        if (!file.endsWith('.php')) continue;
        const files = folders.get(folderOf(file));
        if (files) files.push(file);
        else folders.set(folderOf(file), [file]);
      }
    }
    const folder = folderOf(filePath);
    let verdict = verdicts.get(folder);
    if (verdict === undefined) {
      const files = folders.get(folder) ?? [];
      verdicts.set(folder, (verdict = files.length > 0 && files.filter(isTest).length * 2 >= files.length));
    }
    return verdict;
  };
  const isCopy = (filePath: string): boolean => isTest(filePath) || besideTests(filePath);
  return {
    isCopy,
    pick(found) {
      const real = found.filter((n) => !standsIn(n.filePath));
      const own = real.length > 1 ? real.filter((n) => !isCopy(n.filePath)) : real;
      return own.length === 1 ? own[0]! : null;
    },
  };
}
