/** A literal hook name is a node: who fires it and who is registered on it, closures included. */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { GraphCall } from '../src';
import { wordpressFixture } from './wordpress-fixture';

describe('WordPress hook names', () => {
  const fx = wordpressFixture();
  beforeEach(fx.setup);
  afterEach(fx.teardown);

  const around = (cg: GraphCall, name: string): string[] => {
    const nodes = cg.getNodesByName(name).filter((n) => n.kind === 'constant');
    expect(nodes).toHaveLength(1);
    return cg
      .getCallers(nodes[0]!.id)
      .map(({ node, edge }) => `${edge.metadata?.access} ${node.name}`)
      .sort();
  };

  it('lists the code that fires a hook and the listeners, closures too', async () => {
    fx.write('tabs.php', `<?php
function acme_render_tabs() { return apply_filters('acme_panel_tabs', []); }
function init() {}
add_action('init', function () {});
add_action('plugins_loaded', 'acme_render_tabs');
`);
    fx.write('extra.php', `<?php
add_filter('acme_panel_tabs', function ($tabs) { return $tabs; });
function acme_add_tabs() {
    add_filter('acme_panel_tabs', fn($tabs) => $tabs);
}
function acme_named_tab($tabs) { return $tabs; }
add_filter('acme_panel_tabs', 'acme_named_tab');
`);
    const cg = await GraphCall.init(fx.dir(), { silent: true });
    await cg.indexAll();
    expect(around(cg, 'acme_panel_tabs')).toEqual([
      'fires acme_render_tabs',
      'listens to acme_add_tabs',
      'listens to acme_named_tab',
      'listens to extra.php',
    ]);
    // A core hook only registered on, sharing a function's name, gets no node.
    expect(cg.getNodesByName('init').map((n) => n.kind)).toEqual(['function']);
    expect(around(cg, 'plugins_loaded')).toEqual(['listens to acme_render_tabs']);
    // Name matching must not treat a hook node as the definition of a symbol.
    expect(cg.searchNodes('acme_panel_tabs').map((r) => r.node.name)).toContain('acme_panel_tabs');

    fx.write('tabs.php', `<?php
// moved down
function acme_render_tabs_again() { return apply_filters('acme_panel_tabs', []); }
`);
    await cg.sync();
    expect(around(cg, 'acme_panel_tabs')).toEqual([
      'fires acme_render_tabs_again',
      'listens to acme_add_tabs',
      'listens to acme_named_tab',
      'listens to extra.php',
    ]);
    expect(cg.getNodesByName('plugins_loaded')).toHaveLength(0);

    fx.write('tabs.php', '<?php\n');
    await cg.sync();
    // The node moves to a file that still registers on the hook.
    expect(cg.getNodesByName('acme_panel_tabs').map((n) => n.filePath)).toEqual(['extra.php']);
    expect(around(cg, 'acme_panel_tabs')).toEqual(['listens to acme_add_tabs', 'listens to acme_named_tab', 'listens to extra.php']);
    cg.close();
  });

  it('places the node on the plugin line, not on a test that names it', async () => {
    fx.write('a-tests/CronTest.php', `<?php
function acme_check() { wp_next_scheduled('acme_nightly'); do_action('acme_saved'); }
`);
    fx.write('tests/cron-test.php', `<?php
do_action('acme_saved');
wp_next_scheduled('acme_nightly');
`);
    fx.write('z-plugin.php', `<?php
function acme_boot() { wp_schedule_event(time(), 'daily', 'acme_nightly'); }
add_action('acme_saved', 'acme_boot');
`);
    const cg = await GraphCall.init(fx.dir(), { silent: true });
    await cg.indexAll();
    for (const hook of ['acme_nightly', 'acme_saved']) {
      expect(cg.getNodesByName(hook).map((n) => n.filePath)).toEqual(['z-plugin.php']);
    }
    cg.close();
  });
});
