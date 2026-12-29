/** `register_rest_route` → route nodes, their callbacks, and the scripts that call them. */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { wordpressFixture } from './wordpress-fixture';

describe('WordPress REST routes', () => {
  const fx = wordpressFixture();
  beforeEach(fx.setup);
  afterEach(fx.teardown);

  it('links the route to its callbacks and the scripts to the route', async () => {
    fx.write('rest.php', `<?php
class Demo_Rest {
    public function register() {
        register_rest_route('demo/v1', '/items', array(
            array('methods' => WP_REST_Server::READABLE, 'callback' => array($this, 'list_items'), 'permission_callback' => '__return_true'),
            array('methods' => 'POST', 'callback' => [$this, 'create_item'], 'permission_callback' => [__CLASS__, 'can_write']),
        ));
        register_rest_route('demo/v1', '/items/(?P<id>\\d+)', [
            'callback' => 'demo_get_item',
        ]);
    }
    public function list_items() {}
    public function create_item() {}
    public static function can_write() {}
}
function demo_get_item() {}
`);
    fx.write('app.js', `import apiFetch from '@wordpress/api-fetch';
function loadItems() { return wp.apiFetch({ path: '/demo/v1/items' }); }
function addItem() { return apiFetch({ path: 'demo/v1/items', method: 'POST' }); }
function loadItem(id) { return fetch(\`/wp-json/demo/v1/items/\${id}\`); }
`);
    expect(await fx.edges('wp-rest')).toEqual([
      'GET /wp-json/demo/v1/items -> Demo_Rest::list_items',
      'GET /wp-json/demo/v1/items/:id -> demo_get_item',
      'POST /wp-json/demo/v1/items -> Demo_Rest::can_write',
      'POST /wp-json/demo/v1/items -> Demo_Rest::create_item',
    ]);
    expect(await fx.edges('http-client')).toEqual([
      'addItem -> POST /wp-json/demo/v1/items',
      'loadItem -> GET /wp-json/demo/v1/items/:id',
      'loadItems -> GET /wp-json/demo/v1/items',
    ]);
  });
});
