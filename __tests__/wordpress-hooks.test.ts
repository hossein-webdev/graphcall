/** `do_action` / `apply_filters` reach the callables registered on the same literal hook. */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { wordpressFixture } from './wordpress-fixture';

describe('WordPress hook edges', () => {
  const fx = wordpressFixture();
  beforeEach(fx.setup);
  afterEach(fx.teardown);

  it('links dispatch to registrations across files, literal names only', async () => {
    fx.write('register.php', `<?php
add_action('demo_saved', 'demo_on_saved');
add_filter('demo_title', array('Demo_Titles', 'clean'), 20);
add_action('demo_saved', 'demo_on_saved_again');
add_action('demo_' . $kind, 'demo_dynamic');
// add_action('demo_saved', 'demo_commented');
class Demo_Listener {
    public function __construct() { add_action('demo_saved', [$this, 'listen']); }
    public function listen() {}
}
`);
    fx.write('handlers.php', `<?php
function demo_on_saved() {}
function demo_on_saved_again() {}
function demo_dynamic() {}
function demo_commented() {}
class Demo_Titles { public static function clean($t) { return $t; } }
`);
    fx.write('fire.php', `<?php
function demo_save($kind) {
    do_action('demo_saved', 1);
    return apply_filters("demo_title", 'x');
}
function demo_other($kind) {
    do_action('demo_' . $kind);
    do_action("demo_{$kind}");
    $this->do_action('demo_saved');
}
`);
    expect(await fx.edges('wp-hook')).toEqual([
      'demo_save -> Demo_Listener::listen',
      'demo_save -> Demo_Titles::clean',
      'demo_save -> demo_on_saved',
      'demo_save -> demo_on_saved_again',
    ]);
  });
});

describe('WordPress wrapped callbacks', () => {
  const fx = wordpressFixture();
  beforeEach(fx.setup);
  afterEach(fx.teardown);

  it('links a dispatch to the callback a helper wraps', async () => {
    fx.write('a.php', `<?php
function demo_guard($fn, $label = '') { return $fn; }
function demo_render() {}
add_action('demo_show', demo_guard('demo_render', 'label'));
function demo_go() { do_action('demo_show'); }
`);
    expect(await fx.edges('wp-hook')).toContain('demo_go -> demo_render');
  });
});

describe('WordPress cron hooks', () => {
  const fx = wordpressFixture();
  beforeEach(fx.setup);
  afterEach(fx.teardown);

  it('links scheduling to the callback, and lists who clears the hook', async () => {
    // The hook and its callback share a name, which alone gets no hook node.
    fx.write('a.php', `<?php
function demo_digest() {}
add_action('demo_digest', 'demo_digest');
function demo_plan() { if (!wp_next_scheduled('demo_digest')) { wp_schedule_event(time(), 'hourly', 'demo_digest'); } }
function demo_stop() { wp_clear_scheduled_hook('demo_digest'); }
`);
    expect(await fx.edges('wp-hook')).toContain('demo_plan -> demo_digest');
    const named = await fx.edges('wp-data');
    expect(named.filter((e) => /^demo_(plan|stop) -> demo_digest$/.test(e)).length).toBeGreaterThanOrEqual(2);
  });
});
