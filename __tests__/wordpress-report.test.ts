/** `wp-report`: hooks with one side missing, open REST routes, unused functions. */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'child_process';
import * as path from 'path';
import { GraphCall } from '../src';
import { buildWpReport } from '../src/graph/wp-report';
import { wordpressFixture } from './wordpress-fixture';

const BIN = path.resolve(__dirname, '../dist/bin/graphcall.js');

describe('WordPress report', () => {
  const fx = wordpressFixture();
  beforeEach(fx.setup);
  afterEach(fx.teardown);

  it('lists only what the project can be judged on', async () => {
    fx.write('plugin.php', `<?php
require_once __DIR__ . '/inc.php';
add_action('init', 'demo_boot');
add_action('demo_never_fired', 'demo_boot');
add_action('demo_fired', 'demo_boot');
add_action('demo_cron', 'demo_boot');
add_action('demo_step_two', 'demo_boot');
add_action('woocommerce_thankyou', 'demo_boot');
add_action('demo_book_row_actions', 'demo_boot');
demo_used();
`);
    fx.write('inc.php', `<?php
function demo_boot() {
    do_action('demo_fired');
    do_action('demo_unheard');
    do_action('wp_footer_extra');
    do_action("demo_step_{$step}");
    do_action($hook);
    wp_schedule_single_event(time(), 'demo_cron');
}
function demo_used() {}
function demo_forgotten() {}
function demo_routes($args) {
    register_rest_route('demo/v1', '/open', ['methods' => 'GET', 'callback' => 'demo_used', 'permission_callback' => '__return_true']);
    register_rest_route(self::NS, '/bare', array('callback' => 'demo_used'));
    register_rest_route('demo/v1', '/safe', ['callback' => 'demo_used', 'permission_callback' => 'demo_used']);
    register_rest_route('demo/v1', '/built', $args);
}
add_action('rest_api_init', 'demo_routes');
`);
    const cg = await GraphCall.init(fx.dir(), { silent: true });
    await cg.indexAll();
    const report = buildWpReport(cg);
    cg.close();

    expect(report.ownPrefixes).toEqual(['demo']);
    expect(report.unfiredHooks.map((f) => f.name)).toEqual(['demo_never_fired']);
    expect(report.unheardHooks.map((f) => f.name)).toEqual(['demo_unheard']);
    expect(report.openRoutes.map((r) => `${r.name} ${r.reason}`)).toEqual([
      'demo/v1 /open __return_true',
      'self::NS /bare no permission_callback',
    ]);
    expect(report.unreferenced.map((f) => f.name)).toEqual(['demo_forgotten']);
    expect(report.notChecked).toMatchObject({ dynamicDispatches: 1, unreadableRoutes: 1 });
  });

  it('takes a two-letter prefix that many functions share, or the one it is given', async () => {
    const helpers = Array.from({ length: 10 }, (_, i) => `function ab_helper_${i}() {}`).join('\n');
    fx.write('plugin.php', `<?php\n${helpers}\nadd_action('ab_never', 'ab_helper_0');\nadd_action('abc_never', 'ab_helper_1');\nadd_action('zz_never', 'ab_helper_2');\n`);
    const cg = await GraphCall.init(fx.dir(), { silent: true });
    await cg.indexAll();
    const found = buildWpReport(cg);
    const given = buildWpReport(cg, { prefixes: ['zz_'] });
    cg.close();
    expect(found.ownPrefixes).toEqual(['ab']);
    expect(found.unfiredHooks.map((f) => f.name)).toEqual(['ab_never']);
    expect(given.unfiredHooks.map((f) => f.name)).toEqual(['zz_never']);
  });

  it('says the hook checks were skipped when no prefix can be found', async () => {
    fx.write('plugin.php', "<?php\nfunction ab_boot() {}\nadd_action('ab_never', 'ab_boot');\n");
    const cg = await GraphCall.init(fx.dir(), { silent: true });
    await cg.indexAll();
    expect(buildWpReport(cg)).toMatchObject({ hooksChecked: false, unfiredHooks: [] });
    cg.close();
    const out = execFileSync(process.execPath, [BIN, 'wp-report', fx.dir()], {
      encoding: 'utf-8',
      env: { ...process.env, GRAPHCALL_NO_DAEMON: '1', GRAPHCALL_WASM_RELAUNCHED: '1' },
    });
    expect(out).toContain('Hook checks skipped');
    expect(out).not.toContain('never fired here');
  });

  it('looks only at plugins and themes when the repository holds another app too', async () => {
    fx.write('app/Models/Order.php', "<?php\nnamespace Acme\\Models;\nrequire_once __DIR__ . '/helpers.php';\n");
    fx.write('app/Models/helpers.php', '<?php\nfunction demo_laravel_unused() {}\n');
    fx.write('web/acme-shop/acme-shop.php', "<?php\n/* Plugin Name: Acme Shop */\ndefined('ABSPATH') || exit;\nfunction demo_plugin_unused() {}\n");
    fx.write('web/demo-skin/style.css', '/*\nTheme Name: Demo Skin\n*/\n');
    fx.write('web/demo-skin/functions.php', "<?php\ndefined('ABSPATH') || exit;\nfunction demo_theme_unused() {}\n");
    fx.write('site/wp-content/mu-plugins/demo-loader.php', "<?php\ndefined('ABSPATH') || exit;\nfunction demo_mu_unused() {}\n");
    const cg = await GraphCall.init(fx.dir(), { silent: true });
    await cg.indexAll();
    const report = buildWpReport(cg);
    cg.close();
    expect(report.wordpressRoots).toEqual(['site/wp-content/mu-plugins', 'web/acme-shop', 'web/demo-skin']);
    expect(report.unreferenced.map((f) => f.name).sort()).toEqual(['demo_mu_unused', 'demo_plugin_unused', 'demo_theme_unused']);
    expect(report.ownPrefixes).toEqual(['demo']);
  });

  it('narrows the lists to a folder of the project, and says so', async () => {
    fx.write('one/a.php', "<?php\ndefined('ABSPATH') || exit;\nfunction demo_in_one() {}\n");
    fx.write('two/b.php', "<?php\ndefined('ABSPATH') || exit;\nfunction demo_in_two() {}\n");
    const cg = await GraphCall.init(fx.dir(), { silent: true });
    await cg.indexAll();
    cg.close();
    const out = execFileSync(process.execPath, [BIN, 'wp-report', path.join(fx.dir(), 'one')], {
      encoding: 'utf-8',
      env: { ...process.env, GRAPHCALL_NO_DAEMON: '1', GRAPHCALL_WASM_RELAUNCHED: '1' },
    });
    expect(out).toContain('Only what is under one is listed');
    expect(out).toContain('demo_in_one');
    expect(out).not.toContain('demo_in_two');
  });

  it('judges a file WordPress loads, though nothing includes it', async () => {
    fx.write('main.php', "<?php\ndefined('ABSPATH') || exit;\nfunction demo_forgotten() {}\n");
    fx.write('script.php', '<?php\nfunction demo_run_by_hand() {}\n');
    const cg = await GraphCall.init(fx.dir(), { silent: true });
    await cg.indexAll();
    const report = buildWpReport(cg);
    cg.close();
    expect(report.unreferenced.map((f) => f.name)).toEqual(['demo_forgotten']);
  });

  it('says when a public route checks access itself, or its file is never included', async () => {
    fx.write('demo.php', `<?php
/* Plugin Name: Demo */
require_once DEMO_DIR . 'routes.php';
`);
    fx.write('routes.php', `<?php
function demo_hook_in($request) {
    if (!hash_equals(DEMO_TOKEN, $request->get_header('x-demo'))) { return new WP_Error('no', 'no', ['status' => 403]); }
}
function demo_open() {}
add_action('rest_api_init', function () {
    register_rest_route('demo/v1', '/token', ['callback' => 'demo_hook_in', 'permission_callback' => '__return_true']);
    register_rest_route('demo/v1', '/open', ['callback' => 'demo_open', 'permission_callback' => '__return_true']);
});
`);
    fx.write('old.php', `<?php
register_rest_route('demo/v1', '/old', ['callback' => function () {}, 'permission_callback' => '__return_true']);
`);
    const cg = await GraphCall.init(fx.dir(), { silent: true });
    await cg.indexAll();
    const report = buildWpReport(cg);
    cg.close();
    expect(report.openRoutes.map((r) => [r.name, r.checksAccess, r.notIncluded])).toEqual([
      ['demo/v1 /old', false, true],
      ['demo/v1 /token', true, false],
      ['demo/v1 /open', false, false],
    ]);
  });
});

describe('methods WordPress and WP-CLI call by a name written elsewhere', () => {
  const fx = wordpressFixture();
  beforeEach(fx.setup);
  afterEach(fx.teardown);

  it('counts the names of a literal loop, and the public methods of a WP-CLI command', async () => {
    fx.write('wp-content/plugins/acme-shop/acme-shop.php', `<?php
/* Plugin Name: Demo */
class Demo_Shop {
  public static function remind_today($n) {}
  public static function remind_later($n) {}
  public static function never($n) {}
}
foreach ( array( 'remind_today' => 3, 'remind_later' => 1 ) as $name => $n ) {
  add_filter( "demo_flow_$name", array( 'Demo_Shop', $name ), 10, $n );
}
class Demo_Command {
  public function sync() {}
  private function hidden() {}
}
WP_CLI::add_command( 'demo', Demo_Command::class );
WP_CLI::add_command( 'demo tools', new class() {
  public function purge() {}
} );
`);
    const cg = await GraphCall.init(fx.dir(), { silent: true });
    await cg.indexAll();
    const unused = buildWpReport(cg).unreferenced.map((f) => f.name);
    cg.close();
    expect(unused).toEqual(['Demo_Shop::never', 'Demo_Command::hidden']);
  });
});
