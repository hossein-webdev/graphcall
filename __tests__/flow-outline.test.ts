/** A route or hook name gives the whole chain that follows from it, without code. */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { GraphCall } from '../src';
import { buildFlowOutline, flowEntry } from '../src/graph/flow-outline';
import { ToolHandler } from '../src/mcp/tools';
import { wordpressFixture } from './wordpress-fixture';

describe('flow outline', () => {
  const fx = wordpressFixture();
  beforeEach(fx.setup);
  afterEach(fx.teardown);

  const open = async (): Promise<GraphCall> => {
    fx.write('api.php', `<?php
/** Plugin Name: Demo Shop */
add_action('rest_api_init', function () {
    register_rest_route('demo/v1', '/order', array('methods' => 'POST', 'callback' => 'demo_create', 'permission_callback' => '__return_true'));
});
function demo_create($req) {
    update_option('demo_last_order', 1);
    do_action('demo_order_placed', 1);
}
`);
    fx.write('erp.php', `<?php
add_action('demo_order_placed', 'demo_queue');
function demo_queue($id) {
    if (get_option('demo_erp_on')) {
        demo_push($id);
    }
}
function demo_push($id) {}
`);
    const cg = await GraphCall.init(fx.dir(), { silent: true });
    await cg.indexAll();
    return cg;
  };

  it('follows a route through its handler, the hook it fires and the listeners', async () => {
    const cg = await open();
    const entry = flowEntry(cg, 'POST /wp-json/demo/v1/order');
    expect(entry).not.toBeNull();
    const text = await buildFlowOutline(cg, entry!);
    cg.close();

    const order = ['demo_create', 'writes option demo_last_order', 'fires hook demo_order_placed', 'demo_queue', 'reads option demo_erp_on', 'demo_push'];
    const found = order.map((part) => text.indexOf(part));
    expect(found.every((i) => i >= 0), text).toBe(true);
    expect([...found].sort((a, b) => a - b), text).toEqual(found);
    expect(text).toContain('only if');
    expect(text).not.toContain('function demo_queue');
  });

  it('takes a hook name, and nothing that is not exactly one route or hook', async () => {
    const cg = await open();
    const hook = flowEntry(cg, 'demo_order_placed');
    expect(hook).not.toBeNull();
    const text = await buildFlowOutline(cg, hook!);
    expect(text).toContain('Fired by: demo_create');
    expect(text).toContain('demo_queue');
    expect(flowEntry(cg, 'demo_create')).toBeNull();
    expect(flowEntry(cg, 'how does demo_order_placed work')).toBeNull();
    cg.close();
  });

  it('is what explore answers for a route or a hook alone, and only then', async () => {
    const cg = await open();
    try {
      const explore = async (query: string) =>
        (await new ToolHandler(cg).execute('graphcall_explore', { query })).content?.[0]?.text ?? '';
      for (const query of ['POST /wp-json/demo/v1/order', 'what happens on POST /wp-json/demo/v1/order', '/wp-json/demo/v1/order', 'demo_order_placed']) {
        const text = await explore(query);
        expect(text, query).toContain('demo_push');
        expect(text, query).toContain('only if');
        expect(text, query).toContain('No code shown');
      }
      expect(await explore('demo_queue demo_push')).not.toContain('No code shown');
      expect(await explore('why does POST /wp-json/demo/v1/order return an error when the total is zero')).not.toContain('No code shown');
    } finally {
      cg.close();
    }
  });
});
