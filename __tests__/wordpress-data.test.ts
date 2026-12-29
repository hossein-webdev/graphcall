/** Option, meta and transient keys are nodes their readers and writers link to. */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { GraphCall } from '../src';
import { wordpressFixture } from './wordpress-fixture';

describe('WordPress data keys', () => {
  const fx = wordpressFixture();
  beforeEach(fx.setup);
  afterEach(fx.teardown);

  it('links readers and writers to the key, literal keys only', async () => {
    fx.write('store.php', `<?php
function demo_save($id, $key) {
    update_option('demo_last_paid', time());
    update_post_meta($id, 'demo_total', 1);
    set_transient('demo_cache', [], 60);
    update_option($key, 1);
    update_option("demo_{$id}", 1);
    $this->get_option('demo_method');
    // get_option('demo_commented');
}
function demo_bump($uid) {
    $n = get_user_meta($uid, 'demo_count', true);
    update_user_meta($uid, 'demo_count', $n + 1);
}
`);
    fx.write('read.php', `<?php
function demo_show($id) {
    echo get_option('demo_last_paid');
    echo get_post_meta($id, 'demo_total', true);
    delete_transient('demo_cache');
}
function demo_count() {}
function demo_uses_count() { demo_count(); }
`);
    expect(await fx.edges('wp-data')).toEqual([
      'demo_bump -> demo_count',
      'demo_save -> demo_cache',
      'demo_save -> demo_last_paid',
      'demo_save -> demo_total',
      'demo_show -> demo_cache',
      'demo_show -> demo_last_paid',
      'demo_show -> demo_total',
    ]);

    const cg = await GraphCall.open(fx.dir());
    const keys = cg.searchNodes('demo_last_paid').map((r) => r.node);
    expect(keys.map((n) => n.signature)).toContain("WordPress option key 'demo_last_paid'");
    const access = keys.flatMap((n) => cg.getCallSites(n.id, 'callers'))
      .map((row) => `${row.node.name} ${row.edges[0]!.metadata!.access}`)
      .sort();
    expect(access).toEqual(['demo_save writes', 'demo_show reads']);
    // A function sharing its name with a key still resolves to the function, not the key.
    const count = cg.searchNodes('demo_uses_count')[0]!.node;
    expect(cg.getCallees(count.id).map((c) => c.node.kind)).toEqual(['function']);
    cg.close();
  });
});
