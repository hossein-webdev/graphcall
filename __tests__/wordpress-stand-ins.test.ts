/**
 * A plugin whose test scripts, kept outside a `tests/` folder, define their own
 * WordPress functions and copies of the plugin's classes; REST routes whose
 * namespace is another class's constant; and the questions asked about them.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { GraphCall } from '../src';
import { ToolHandler } from '../src/mcp/tools';
import { restRoutes, tableUses } from '../src/resolution/frameworks/wordpress';
import { wordpressFixture } from './wordpress-fixture';

const API = `<?php
class Demo_Api {
    const NS = 'demo/v1';
    public static function routes() {
        register_rest_route(self::NS, '/items', ['methods' => 'GET', 'callback' => [__CLASS__, 'get_items'], 'permission_callback' => '__return_true']);
    }
    public static function get_items($r) {
        if (!wc_get_product(1)) return new WP_Error('x', 'No product');
        return Demo_Area::lookup('a');
    }
    public static function assets() {
        wp_localize_script('demo', 'demoConfig', ['restUrl' => esc_url_raw(rest_url(Demo_Api::NS)), 'nonce' => '']);
        $ns = class_exists('Demo_Api') ? Demo_Api::NS : 'demo/v1';
        echo wp_json_encode(['restUrl' => rest_url($ns), 'enquiry' => rest_url((class_exists('Demo_Api') ? Demo_Api::NS : 'demo/v1') . '/enquiry')]);
    }
}
`;
const ORDERS = `<?php
class Demo_Orders {
    const NS = 'orders-table';
    public static function init() {
        add_action('demo_tick', array('Demo_Area', 'refresh'));
        add_action('init', array('Demo_Orders', 'start'));
        add_action('demo_label', array('Demo_Label', 'create'));
        add_action('user_register', function ($id) { demo_queue($id); });
    }
    public static function register_routes() {
        register_rest_route(Demo_Api::NS, '/enquiry', ['methods' => 'POST', 'callback' => [__CLASS__, 'create'], 'permission_callback' => '__return_true']);
        $ns = Demo_Api::NS;
        foreach (['limits', 'hours'] as $what) {
            register_rest_route($ns, '/admin/things/' . $what, ['methods' => 'PUT', 'callback' => function ($r) use ($what) { return Demo_Orders::save($what); }, 'permission_callback' => '__return_true']);
        }
    }
    public static function create($r) { return Demo_Orders::save('x'); }
    public static function save($what) { return update_option('demo_' . $what, 1); }
    public static function start() { return 1; }
    public static function build_prices($rows) { return count($rows); }
}
class Demo_Label { public static function create($x) { return $x; } }
function demo_queue($id) { return $id; }
`;
const AREA = `<?php
class Demo_Area {
    public static function lookup($code) { return get_option('demo_areas'); }
    public static function refresh() { delete_transient('demo_areas'); }
}
`;
const SCRIPT = `(function () {
  const config = window.demoConfig;
  const base = config.restUrl;
  function load() { return fetch(config.restUrl + '/items?page=' + 2); }
  function send(body) { return fetch(\`\${config.restUrl}/enquiry\`, { method: 'POST', body }); }
  function limits(name) { return fetch(base + '/admin/things/' + name, { method: 'PUT' }); }
})();
`;
const ADMIN = `const conf = JSON.parse(document.querySelector('#demo').dataset.demoConfig);
const api = async (verb, path, body) => {
  const url = conf.restUrl.replace(/\\/$/, '') + path;
  return (await fetch(url, { method: verb, body })).json();
};
class Panel {
  request(path, data) { return fetch(conf.restUrl + '/' + path, { method: data ? 'POST' : 'GET', body: data }); }
  open() { return this.request('items'); }
  ask(d) { return this.request('enquiry', d); }
}
function putThing(name) { return api('PUT', '/admin/things/' + name); }
function guess(verb) { return api(verb, '/items'); }
function whole() { return fetch(conf.enquiry, { method: 'POST' }); }
`;
const standIn = (n: number): string => `<?php
class Demo_Area { public static function lookup($c) { return ${n}; } public static function refresh() { return ${n}; } }
class WP_Error { public function __construct($a, $b) {} }
function get_option($k) { return ${n}; }
function wc_get_product($id) { return ${n}; }
function init() { return ${n}; }
function given($x) { return ${n}; }
echo given(Demo_Area::lookup('q'));
`;

describe('WordPress test scripts and shared route constants', () => {
  const fx = wordpressFixture();
  let cg: GraphCall;
  const explore = async (query: string): Promise<string> => {
    const result = await new ToolHandler(cg).execute('graphcall_explore', { query });
    return result.content[0]!.text as string;
  };
  beforeAll(async () => {
    fx.setup();
    fx.write('demo.php', '<?php\n/* Plugin Name: Demo */\nDemo_Orders::init();\n');
    fx.write('inc/api.php', API);
    fx.write('inc/orders.php', ORDERS);
    fx.write('inc/area.php', AREA);
    fx.write('assets/app.js', SCRIPT);
    fx.write('assets/admin.js', ADMIN);
    fx.write('dev/suite/test-label.php', "<?php\nclass Demo_Label { public static function create($x) { return 'fake'; } }\n");
    fx.write('dev/suite/fakes.php', "<?php\nclass Demo_Label { public static function create($x) { return 'fake'; } }\n");
    for (let n = 1; n <= 5; n++) fx.write(`dev/check-${n}.php`, standIn(n));
    cg = await GraphCall.init(fx.dir(), { silent: true });
    await cg.indexAll();
  }, 60_000);
  afterAll(() => { cg?.close(); fx.teardown(); });

  const targets = (name: string): string[] => cg.getNodesByName(name).filter((n) => !n.filePath.startsWith('dev/'))
    .flatMap((n) => cg.getOutgoingEdges(n.id)).filter((e) => e.kind !== 'contains').map((e) => cg.getNode(e.target)!).map((n) => `${n.filePath}:${n.name}`);

  it("links the plugin's code to its own class and never to a script's stand-in", () => {
    expect(targets('get_items')).toEqual(['inc/area.php:lookup']);
    const own = cg.getNodesByName('lookup').find((n) => n.filePath === 'inc/area.php')!;
    expect(cg.getCallers(own.id).map((c) => c.node.name)).toEqual(['get_items']);
  });

  it('names a route by a constant of another class, and a part known at run time as a parameter', () => {
    expect(cg.getNodesByKind('route').map((n) => n.name).sort()).toEqual([
      'GET /wp-json/demo/v1/items', 'POST /wp-json/demo/v1/enquiry', 'PUT /wp-json/demo/v1/admin/things/:what',
    ]);
  });

  it('links a script to the routes through the address PHP hands it', () => {
    const routesOf = (name: string): string[] => cg.getCallees(cg.getNodesByName(name).find((n) => n.filePath === 'assets/app.js')!.id).map((c) => c.node.name);
    expect(routesOf('load')).toEqual(['GET /wp-json/demo/v1/items']);
    expect(routesOf('send')).toEqual(['POST /wp-json/demo/v1/enquiry']);
    expect(routesOf('limits')).toEqual(['PUT /wp-json/demo/v1/admin/things/:what']);
  });

  it("follows a script's own request function to the route of each call", () => {
    const routesOf = (name: string): string[] => cg.getCallees(cg.getNodesByName(name).find((n) => n.filePath === 'assets/admin.js')!.id)
      .map((c) => c.node).filter((n) => n.kind === 'route').map((n) => n.name);
    expect(routesOf('putThing')).toEqual(['PUT /wp-json/demo/v1/admin/things/:what']);
    expect(routesOf('open')).toEqual(['GET /wp-json/demo/v1/items']);
    expect(routesOf('ask')).toEqual(['POST /wp-json/demo/v1/enquiry']);
    expect(routesOf('whole')).toEqual(['POST /wp-json/demo/v1/enquiry']);
    // Which method `verb` is, the call does not say.
    expect(routesOf('guess')).toEqual([]);
    // The request function itself sends to no one route.
    expect(routesOf('api')).toEqual([]);
    expect(routesOf('request')).toEqual([]);
  });

  it("links a hook to the plugin's class when a test, and a file of fakes beside it, copy that", async () => {
    const own = cg.getNodesByName('Demo_Label').find((n) => n.filePath === 'inc/orders.php')!;
    const hook = cg.getNodesByName('demo_label')[0]!;
    expect(cg.getIncomingEdges(hook.id).map((e) => cg.getNode(e.source)!).filter((n) => n.name === 'create').map((n) => n.filePath)).toEqual([own.filePath]);
    expect(await explore('Demo_Label')).toMatch(/defined at `inc\/orders.php[\s\S]*2 test scripts define stand-ins/);
  });

  it('answers a method with stand-ins from the real one', async () => {
    const answer = await explore('Demo_Area::lookup');
    expect(answer).toContain('defined at `inc/area.php:3`');
    expect(answer).toContain('5 test scripts define stand-ins');
    expect(answer.length).toBeLessThan(1500);
  });

  it('reads the names out of a pasted error message', async () => {
    for (const query of ['PHP Fatal error: Uncaught TypeError: count(): Argument #1 must be of type array, null given in Demo_Orders::build_prices', 'TypeError null given Demo_Orders::build_prices']) {
      const answer = await explore(query);
      expect(answer).toMatch(/^\*\*`Demo_Orders::build_prices`/);
      expect(answer).not.toContain('given(');
    }
  });

  it('follows a hook into its closure, and a route asked for by the end of its path', async () => {
    expect(await explore('what happens on user_register')).toMatch(/closure[^\n]*\n\s+- demo_queue/);
    expect(await explore('PUT /admin/things/limits')).toMatch(/^\*\*Flow from `PUT \/wp-json\/demo\/v1\/admin\/things\/:what`[\s\S]*Demo_Orders::save/);
    const missing = await explore('POST /wp-json/demo/v1/nothing');
    expect(missing).toMatch(/^No route `POST \/wp-json\/demo\/v1\/nothing` is in the index/);
    expect(missing.length).toBeLessThan(1000);
  });

  it('lists the listeners of a hook that shares its name with functions', async () => {
    const answer = await explore('which callbacks are hooked on init');
    expect(answer).toContain('**Listeners** (1)\n- `Demo_Orders::start`');
    const tick = await explore('Demo_Area::refresh');
    expect(tick).toContain('**Listens to** `demo_tick` (registered at `inc/orders.php:5`)');
  });

  it("takes a type's own members, not a namesake of another class", async () => {
    const answer = await explore('Demo_Orders register_routes create');
    expect(answer).toContain('`Demo_Orders::create`');
    expect(answer).not.toContain('Demo_Label');
  });

  it('counts the uses of a class through its members', async () => {
    expect(await explore('Demo_Orders')).toMatch(/Its members are used on \d+ lines: [^\n]*`save` 2/);
  });

  it('says a message is written nowhere, and answers a question as before', async () => {
    expect(await explore('Your delivery window could not be reserved, please try again later.')).toMatch(/is not written on any line of the \d+ indexed files/);
    expect(await explore('How could the orders not be saved in your cart?')).not.toContain('is not written on any line');
  });

  it('reads tables out of SQL handed to a method of the project', () => {
    const uses = tableUses(`<?php class A { function a($id) { global $wpdb; $t = $wpdb->prefix . 'demo_rows';
      Store::rows("SELECT * FROM {$wpdb->prefix}demo_rows");
      $this->db->q("DELETE FROM $t WHERE id = " . $id);
      $sql = "UPDATE $t SET a = 1"; Store::q($sql);
      $wpdb->get_results($wpdb->prepare("SELECT a FROM $t WHERE b = %d", 1)); Store::note($id); } }`);
    expect(uses.map((u) => `${u.line} ${u.access} ${u.key}`)).toEqual(['2 reads demo_rows', '3 writes demo_rows', '4 writes demo_rows', '5 reads demo_rows']);
  });

  it('reads the options of a route from a variable, and keeps one it cannot read', () => {
    const routes = restRoutes(`<?php class A { protected $namespace = 'demo/v2'; function r($ns, $o) {
      $args = array('methods' => 'POST', 'callback' => 'demo_save');
      register_rest_route($this->namespace, '/save', $args);
      register_rest_route($this->namespace, '/merged', array_merge($o, array('methods' => 'GET', 'callback' => 'demo_get')));
      register_rest_route($ns, '/late', $o); } }`);
    expect(routes.map((r) => `${r.method} ${r.path} ${r.callback ?? '-'}`)).toEqual([
      "POST /wp-json/demo/v2/save 'demo_save'", "GET /wp-json/demo/v2/merged 'demo_get'", 'ANY /wp-json/{$ns}/late -',
    ]);
  });
});
