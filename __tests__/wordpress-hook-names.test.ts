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
      'listens to acme_named_tab',
      'listens to {closure:acme_panel_tabs}',
      'listens to {closure:acme_panel_tabs}',
    ]);
    // A core hook sharing a function's name has its own node, and the function gains no caller.
    expect(around(cg, 'init')).toEqual(['listens to {closure:init}']);
    const fn = cg.getNodesByName('init').find((n) => n.kind === 'function')!;
    expect(cg.getCallers(fn.id)).toEqual([]);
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
      'listens to acme_named_tab',
      'listens to {closure:acme_panel_tabs}',
      'listens to {closure:acme_panel_tabs}',
    ]);
    expect(cg.getNodesByName('plugins_loaded')).toHaveLength(0);

    fx.write('tabs.php', '<?php\n');
    await cg.sync();
    // The node moves to a file that still registers on the hook.
    expect(cg.getNodesByName('acme_panel_tabs').map((n) => n.filePath)).toEqual(['extra.php']);
    expect(around(cg, 'acme_panel_tabs')).toEqual(['listens to acme_named_tab', 'listens to {closure:acme_panel_tabs}', 'listens to {closure:acme_panel_tabs}']);
    cg.close();
  });

  it('leaves a call of the function on the function when a hook shares its name', async () => {
    fx.write('a-hooks.php', `<?php
add_action('init', 'acme_boot');
add_filter('body_class', 'acme_boot');
function acme_boot() {}
`);
    fx.write('z-lib.php', `<?php
class Acme_Page { public function body_class() { return ''; } }
function init() {}
function acme_start(Acme_Page $page) { init(); $page->body_class(); }
`);
    const cg = await GraphCall.init(fx.dir(), { silent: true });
    await cg.indexAll();
    const callers = (name: string, kind: string): string[] => {
      const node = cg.getNodesByName(name).find((n) => n.kind === kind)!;
      return cg.getCallers(node.id).map((c) => c.node.name).sort();
    };
    const check = (): void => {
      expect(callers('init', 'function')).toEqual(['acme_start']);
      expect(callers('body_class', 'method')).toEqual(['acme_start']);
      expect(callers('init', 'constant')).toEqual(['acme_boot']);
      expect(callers('body_class', 'constant')).toEqual(['acme_boot']);
    };
    check();
    fx.write('z-lib.php', `<?php
// moved
class Acme_Page { public function body_class() { return ''; } }
function init() {}
function acme_start(Acme_Page $page) { init(); $page->body_class(); }
`);
    await cg.sync();
    check();
    cg.close();
  });

  it('counts no registration written inside a string or a heredoc', async () => {
    fx.write('writer.php', `<?php
?><p>Don't stop</p><?php
function acme_cb() {}
function acme_write() {
    return <<<PHP
<?php
add_action('acme_ghost', 'acme_cb');
do_action('acme_ghost_fired');
PHP;
}
function acme_quote() { return "add_filter('acme_quoted', 'acme_cb');"; }
add_action('acme_real', 'acme_cb');
`);
    const cg = await GraphCall.init(fx.dir(), { silent: true });
    await cg.indexAll();
    for (const hook of ['acme_ghost', 'acme_ghost_fired', 'acme_quoted']) expect(cg.getNodesByName(hook)).toEqual([]);
    expect(around(cg, 'acme_real')).toEqual(['listens to acme_cb']);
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
