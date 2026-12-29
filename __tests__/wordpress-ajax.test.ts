/** A script's `action` name reaches the `wp_ajax_*` handler registered for it. */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { wordpressFixture } from './wordpress-fixture';

describe('WordPress AJAX edges', () => {
  const fx = wordpressFixture();
  beforeEach(fx.setup);
  afterEach(fx.teardown);

  it('links every way of sending the action, and nothing unregistered', async () => {
    fx.write('ajax.php', `<?php
add_action('wp_ajax_demo_save', 'demo_save');
add_action('wp_ajax_nopriv_demo_save', 'demo_save');
add_action('wp_ajax_demo_load', 'demo_load');
function demo_save() {}
function demo_load() {}
`);
    fx.write('app.js', `function byObject() { jQuery.post(ajaxurl, { action: 'demo_save', id: 1 }); }
function byForm(fd) { fd.append('action', 'demo_load'); }
function byQuery() { fetch(ajaxurl + '?action=demo_load'); }
function unknown() { send({ action: 'demo_missing' }); }
// function commented() { send({ action: 'demo_save' }); }
`);
    expect(await fx.edges('wp-ajax')).toEqual([
      'byForm -> demo_load',
      'byObject -> demo_save',
      'byQuery -> demo_load',
    ]);
  });
});
