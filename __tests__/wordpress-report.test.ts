/** `wp-report`: hooks with one side missing, open REST routes, unused functions. */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { GraphCall } from '../src';
import { buildWpReport } from '../src/graph/wp-report';
import { wordpressFixture } from './wordpress-fixture';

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

  it('judges a file WordPress loads, though nothing includes it', async () => {
    fx.write('main.php', "<?php\ndefined('ABSPATH') || exit;\nfunction demo_forgotten() {}\n");
    fx.write('script.php', '<?php\nfunction demo_run_by_hand() {}\n');
    const cg = await GraphCall.init(fx.dir(), { silent: true });
    await cg.indexAll();
    const report = buildWpReport(cg);
    cg.close();
    expect(report.unreferenced.map((f) => f.name)).toEqual(['demo_forgotten']);
  });
});
