/** Database tables, hook names built from a constant, access checks, and core's own functions. */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { GraphCall } from '../src';
import { buildFlowOutline, flowEntry } from '../src/graph/flow-outline';
import { tableUses } from '../src/resolution/frameworks/wordpress';
import { wordpressFixture } from './wordpress-fixture';

const uses = (body: string) => tableUses(`<?php\n${body}`).map((u) => `${u.access} ${u.key}`);

describe('tableUses', () => {
  it('reads the table from every way a plugin writes one', () => {
    expect(uses("$wpdb->insert($wpdb->prefix . 'demo_a', []);")).toEqual(['writes demo_a']);
    expect(uses('$wpdb->update("{$wpdb->prefix}demo_a", [], []);')).toEqual(['writes demo_a']);
    expect(uses("$t = $wpdb->prefix . 'demo_a';\n$wpdb->delete($t, []);")).toEqual(['writes demo_a']);
    expect(uses('$t = $wpdb->prefix . \'demo_a\';\n$wpdb->get_results("SELECT * FROM {$t} WHERE 1");')).toEqual(['reads demo_a']);
    expect(uses('$wpdb->query("DELETE FROM {$wpdb->prefix}demo_a WHERE x = 1");')).toEqual(['writes demo_a']);
    expect(uses('$wpdb->get_var($wpdb->prepare("SELECT a FROM " . $wpdb->prefix . "demo_a WHERE id = %d", 1));')).toEqual(['reads demo_a']);
    expect(uses('$sql = "SELECT a FROM {$wpdb->posts} p JOIN {$wpdb->prefix}demo_a d";\n$wpdb->get_results($sql);')).toEqual(['reads posts', 'reads demo_a']);
    expect(uses('dbDelta("CREATE TABLE IF NOT EXISTS {$wpdb->prefix}demo_a (id INT)");')).toEqual(['creates demo_a']);
    expect(uses("class A { const T = 'demo_a';\nfunction table() { global $wpdb; return $wpdb->prefix . self::T; }\nfunction go() { $wpdb->insert(self::table(), []); } }")).toEqual(['writes demo_a']);
  });

  it('takes no table from a name it cannot read, or from another function', () => {
    expect(uses('$wpdb->insert($table, []);')).toEqual([]);
    expect(uses("function a() { $t = $wpdb->prefix . 'demo_a'; }\nfunction b($t) { $wpdb->insert($t, []); }")).toEqual([]);
    expect(uses('$wpdb->query("START TRANSACTION");\n$x = $wpdb->insert_id;')).toEqual([]);
  });
});

describe('WordPress flow', () => {
  const fx = wordpressFixture();
  beforeEach(fx.setup);
  afterEach(fx.teardown);

  const PLUGIN = `<?php
/** Plugin Name: Demo Shop */
class Demo_Api {
    const ACTION = 'demo_save_card';
    public function boot() {
        add_action('rest_api_init', array($this, 'routes'));
        add_action('wp_ajax_' . self::ACTION, array($this, 'save'));
    }
    public function routes() {
        register_rest_route('demo/v1', '/card', array(
            'methods' => 'POST',
            'callback' => array($this, 'save'),
            'permission_callback' => function () {
                return current_user_can('manage_options');
            },
        ));
        register_rest_route('demo/v1', '/open', array('methods' => 'POST', 'callback' => array($this, 'save'), 'permission_callback' => '__return_true'));
        register_rest_route('demo/v1', '/own', array('methods' => 'POST', 'callback' => array($this, 'save'), 'permission_callback' => array($this, 'may')));
    }
    public function may() { return true; }
    public function save($req) {
        global $wpdb;
        if (is_admin()) { demo_log(1); }
        $old = get_post_meta($req['id'], '_demo_card', true);
        if (!$old) {
            $wpdb->insert($wpdb->prefix . 'demo_cards', array());
        }
        update_post_meta($req['id'], '_demo_card', 1);
        do_action('demo_card_saved');
    }
}
function demo_log($m) {}
`;
  const open = async (): Promise<GraphCall> => {
    fx.write('demo.php', PLUGIN);
    fx.write('inc/install.php', '<?php\nfunction demo_install() {\n    global $wpdb;\n    dbDelta("CREATE TABLE {$wpdb->prefix}demo_cards (id INT)");\n}\n');
    fx.write('inc/listeners.php', `<?php
${[1, 2, 3, 4].map((n) => `add_action('demo_card_saved', 'demo_on_${n}');\nfunction demo_on_${n}() { demo_a_${n}(); demo_b_${n}(); }\nfunction demo_a_${n}() {}\nfunction demo_b_${n}() {}`).join('\n')}
`);
    fx.write('tools/stubs.php', '<?php\nfunction is_admin() { return false; }\n');
    const cg = await GraphCall.init(fx.dir(), { silent: true });
    await cg.indexAll();
    return cg;
  };

  it('shows who may call a route, and reads apart from writes', async () => {
    const cg = await open();
    const flow = async (query: string): Promise<string> => buildFlowOutline(cg, flowEntry(cg, query)!);
    const text = await flow('POST /wp-json/demo/v1/card');
    const steps = ["access check: current_user_can('manage_options')", 'Demo_Api::save', 'reads post meta _demo_card', 'writes database table demo_cards', 'writes post meta _demo_card', 'fires hook demo_card_saved'];
    expect(steps.map((s) => text.indexOf(s)).every((at, i, all) => at >= 0 && (i === 0 || at > all[i - 1]!)), text).toBe(true);
    expect(text).toMatch(/writes database table demo_cards.*only if/);
    expect(text).not.toContain('stubs.php');
    expect(await flow('POST /wp-json/demo/v1/open')).toContain('access check: none, open to everyone');
    expect(await flow('POST /wp-json/demo/v1/own')).toContain('access check: Demo_Api::may');
    cg.close();
  });

  it('lists every listener of a hook before what they do', async () => {
    const cg = await open();
    const text = await buildFlowOutline(cg, flowEntry(cg, 'demo_card_saved')!, 6);
    for (const n of [1, 2, 3, 4]) expect(text).toContain(`- demo_on_${n}`);
    cg.close();
  });

  it('knows a hook named by a constant, and one table across files, defined where it is created', async () => {
    const cg = await open();
    expect(flowEntry(cg, 'wp_ajax_demo_save_card')).not.toBeNull();
    const tables = cg.getNodesByName('demo_cards');
    expect(tables.map((n) => `${n.filePath}:${n.startLine}`)).toEqual(['inc/install.php:4']);
    cg.close();
  });
});
