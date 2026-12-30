/** Closures given to hooks and routes, tables named through a helper, and scripts that call a plugin's routes. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { GraphCall } from '../src';
import { ToolHandler } from '../src/mcp/tools';
import { extractFromSource } from '../src/extraction/tree-sitter';
import { initGrammars, loadGrammarsForLanguages } from '../src/extraction/grammars';
import { wordpressFixture } from './wordpress-fixture';

const PLUGIN = `<?php
/* Plugin Name: Demo Parcels */
class Demo_DB {
    public static function t($name) { global $wpdb; return $wpdb->prefix . 'demo_' . $name; }
    public static function install() { dbDelta("CREATE TABLE " . self::t('ai_usage') . " (id bigint)"); }
    public static function note($cost) { global $wpdb; $wpdb->insert(self::t('ai_usage'), array('cost' => $cost)); }
}
class Demo_Leads {
    const NS = 'demo/v1';
    public function routes() {
        register_rest_route(self::NS, '/lead/verify', ['methods' => 'POST', 'permission_callback' => '__return_true', 'callback' => [$this, 'verify']]);
        register_rest_route(self::NS, '/lead/token', ['methods' => 'GET', 'permission_callback' => '__return_true', 'callback' => function ($r) { return $this->token($r); }]);
        $box = new Demo_Mailer();
        add_action('demo_done', function ($id) use ($box) {
            $this->release($id);
            $box->deliver($id);
        });
    }
    public function verify($request) {
        $lead = $this->get((int) $request['id']);
        if (!$lead || $lead->status !== 'verify') return $this->ok();
        if ($request['quick'] === '') {
            return self::fail('Please complete the quick check.', 400);
        }
        do_action('demo_done', 1);
        Demo_DB::note(3);
        return $this->ok();
    }
    public function token($r) { return wp_remote_post('https://api.example.com/token', []); }
    public function get($id) { return null; }
    public function ok() { return ['ok' => true]; }
    public static function fail($m, $c) { return new WP_Error('x', $m); }
    public function release($id) { return $id; }
}
class Demo_Mailer { public function deliver($id) { wp_mail('a@example.com', 'x', $id); } }
class Demo_Relay { public function verify($x) { return $x; } }
`;
const SCRIPT = `(function () {
  var API = location.origin + '/wp-json/demo/v1';
  function token() { return fetch(API + '/lead/token', { credentials: 'same-origin' }); }
  window.demoVerify = function (id) {
    return token().then(function () { return fetch(API + '/lead/verify', { method: 'POST', body: id }); });
  };
  function arrivePage() { return 1; }
})();
`;

describe('WordPress closures', () => {
  const fx = wordpressFixture();
  let cg: GraphCall;
  const explore = async (query: string): Promise<string> => {
    const result = await new ToolHandler(cg).execute('graphcall_explore', { query });
    expect(result.isError ?? false).toBe(false);
    return result.content?.[0]?.text ?? '';
  };
  const calls = (from: string): string[] => {
    const rows = (cg as any).db.db.prepare(
      `SELECT DISTINCT t.qualified_name q FROM edges e JOIN nodes s ON s.id = e.source JOIN nodes t ON t.id = e.target
       WHERE e.kind = 'calls' AND s.name = ? ORDER BY 1`,
    ).all(from) as { q: string }[];
    return rows.map((r) => r.q);
  };

  beforeAll(async () => {
    fx.setup();
    fx.write('demo.php', PLUGIN);
    fx.write('assets/track.js', SCRIPT);
    fx.write('assets/portal.css', '.parcel-badge { color: red; }\n');
    fx.write('pages/notfound.html', '<html><script type="text/x-dc">\ncomponentDidMount() { arrivePage(); this.init(); }\ninit() { return 2; }\n</script></html>\n');
    cg = await GraphCall.init(fx.dir(), { silent: true });
    await cg.indexAll();
  });
  afterAll(() => { cg?.close(); fx.teardown(); });

  it('makes the calls inside a closure the closure’s, a captured variable’s too', () => {
    expect(calls('{closure:demo_done}')).toEqual(['Demo_Leads::release', 'Demo_Mailer::deliver']);
    expect(calls('routes')).not.toContain('Demo_Leads::release');
  });

  it('follows a hook and a route into their closures', async () => {
    const hook = await explore('demo_done');
    expect(hook).toMatch(/- closure .*\n(?:.*\n)*? {2}- Demo_Leads::release/);
    expect(hook).toContain('Demo_Mailer::deliver');
    expect(hook).toContain('sends mail');
    const route = await explore('GET /wp-json/demo/v1/lead/token');
    expect(route).toContain('Demo_Leads::token');
    expect(route).toContain('wp_remote_post');
  });

  it('links the script that calls a route, its address held in a variable of a wrapped script', async () => {
    const flow = await explore('POST /wp-json/demo/v1/lead/verify');
    expect(flow).toContain('Called by: demoVerify assets/track.js:5');
    // An early return is a condition of what follows it.
    expect(flow).toMatch(/Demo_DB::note.*\n?/);
    expect(flow).toContain("$lead->status !== 'verify'");
  });

  it('finds a table named through a helper method', async () => {
    const table = await explore('ai_usage');
    expect(table).toContain('creates database table `ai_usage`');
    expect(table).toContain('Demo_DB::note');
  });

  it('shows the lines around a text inside the method the query names, quoted or not', async () => {
    for (const query of ['"Please complete the quick check." Demo_Leads::verify', 'Please complete the quick check. Demo_Leads::verify']) {
      const text = await explore(query);
      expect(text).toContain("self::fail('Please complete the quick check.'");
      expect(text).not.toContain('class Demo_DB');
      expect(text).not.toContain('Demo_Relay');
    }
  });

  it('says a quoted sentence is written nowhere', async () => {
    const text = await explore('"this sentence is written nowhere here"');
    expect(text).toContain('is not written on any line');
    expect(text.length).toBeLessThan(500);
  });

  it('answers names from the page the query names', async () => {
    const text = await explore('componentDidMount init pages/notfound.html');
    expect(text).toMatch(/`init`:\n- :2 .*\n- :3 /);
    expect(text).not.toContain('Demo_');
  });

  it('answers the exact name and says one line about the rest', async () => {
    const label = await explore('CASE-02-pending arrivePage');
    expect(label).toContain('`CASE-02-pending`');
    expect(label).toContain('defined at `assets/track.js:7`');
    // The page's script calls it, which no edge says.
    expect(label).toContain('pages/notfound.html:2');
    const lacks = await explore('Demo_Relay deliver');
    expect(lacks).toContain('has no member `deliver`');
    expect(lacks).toContain('Demo_Mailer::deliver');
    const badge = await explore('scrollPaddingTop parcel-badge');
    expect(badge).toContain('assets/portal.css:1');
    expect(badge).toContain('**Not in the index:** `scrollPaddingTop`');
  });
});

describe('closures of a large file', () => {
  it('cost in proportion to the file, and keep nested and same-line ones apart', async () => {
    await initGrammars();
    await loadGrammarsForLanguages(['php']);
    const extract = (n: number) => extractFromSource('demo.php', file(n), 'php', ['wordpress']);
    const file = (n: number): string => `<?php\n${Array.from({ length: n }, (_, i) =>
      `add_action('demo_${i}', function () { one_${i}(); }); add_action('demo_b${i}', function () { two_${i}(); add_action('demo_c${i}', function () { three_${i}(); }); });`).join('\n')}\n`;
    const small = extract(3);
    const closures = small.nodes.filter((n) => n.name.startsWith('{closure:'));
    expect(closures).toHaveLength(9);
    const owner = (call: string): string | undefined =>
      small.nodes.find((n) => n.id === small.unresolvedReferences.find((r) => r.referenceName === call)?.fromNodeId)?.name;
    expect([owner('one_1'), owner('two_1'), owner('three_1')]).toEqual(['{closure:demo_1}', '{closure:demo_b1}', '{closure:demo_c1}']);

    const time = (n: number): number => { const s = performance.now(); extract(n); return performance.now() - s; };
    time(500);
    const [quarter, whole] = [time(2000), time(8000)];
    expect(whole).toBeLessThan(quarter * 10 + 1000);
  }, 60_000);
});
