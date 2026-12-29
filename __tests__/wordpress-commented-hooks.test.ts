import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { GraphCall } from '../src';
import { ToolHandler } from '../src/mcp/tools';
import { commentedRegistrationNote } from '../src/graph/commented-registration';

describe('commented-out WordPress registrations', () => {
  let dir: string;
  let cg: GraphCall | undefined;

  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-off-')); });
  afterEach(() => { cg?.close(); cg = undefined; fs.rmSync(dir, { recursive: true, force: true }); });

  async function index(body: string) {
    fs.writeFileSync(path.join(dir, 'fees.php'), `<?php\n${body}\n`);
    cg = await GraphCall.init(dir, { silent: true });
    await cg.indexAll();
    return cg;
  }
  const noteFor = async (body: string, name = 'demo_add_fee') => {
    const graph = await index(body);
    return commentedRegistrationNote(graph, graph.getNodesByName(name));
  };
  const fn = 'function demo_add_fee() {}';

  it.each([
    ['// add_action', `// add_action( 'cart_fees', 'demo_add_fee' );`],
    ['# add_filter', `# add_filter('cart_total', 'demo_add_fee', 10);`],
    ['// add_shortcode', `// add_shortcode('demo_fee', 'demo_add_fee');`],
    ['a hook registration', `// register_activation_hook(__FILE__, 'demo_add_fee');`],
    ['a REST callback key', `//   'callback' => 'demo_add_fee',`],
    ['a multi-line block', `/*\n * add_action(\n *   'cart_fees',\n *   'demo_add_fee'\n * );\n */`],
    ['consecutive line comments', `// add_action(\n//   'cart_fees', 'demo_add_fee'\n// );`],
  ])('notes %s', async (_form, comment) => {
    expect(await noteFor(`${comment}\n${fn}`)).toMatch(/^Registration is commented out at fees\.php:\d+: /);
  });

  it('says where, and quotes the line', async () => {
    expect(await noteFor(`// RETIRED\n// add_action( 'cart_fees', 'demo_add_fee' );\n${fn}`))
      .toBe("Registration is commented out at fees.php:3: add_action( 'cart_fees', 'demo_add_fee' )");
  });

  it.each([
    ['a live registration only', `add_action('cart_fees', 'demo_add_fee');`],
    ['live and commented', `add_action('cart_fees', 'demo_add_fee');\n// add_action('old', 'demo_add_fee');`],
    ['the name in prose', `// demo_add_fee used to run on cart_fees`],
    ['the name as the hook, not the callback', `// add_action('demo_add_fee', 'other');`],
    ['a registration inside a string', `$doc = "// add_action('cart_fees', 'demo_add_fee');";`],
    ['a registration in inline HTML', `?>\n<p>// add_action('cart_fees', 'demo_add_fee');</p>\n<?php`],
  ])('says nothing for %s', async (_case, code) => {
    expect(await noteFor(`${code}\n${fn}`)).toBeUndefined();
  });

  it('matches a method only by a callback that can mean it', async () => {
    expect(await noteFor(
      `class Demo_Fees {\n  public function __construct() {\n    // add_action('cart_fees', array($this, 'add'));\n  }\n  public function add() {}\n}`,
      'add',
    )).toContain("array($this, 'add')");
  });

  it('keeps the note when explore is asked about several symbols', async () => {
    const graph = await index(`// add_action('cart_fees', 'demo_add_fee');\n${fn}\nfunction demo_total() { demo_round(); }\nfunction demo_round() {}`);
    const explored = await new ToolHandler(graph).execute('graphcall_explore', { query: 'demo_add_fee demo_total demo_round' });
    expect(explored.content[0]!.text).toContain('no active callers. Registration is commented out at fees.php:2');
  });

  it('shows the note in callers and explore, and makes no edge', async () => {
    const graph = await index(`// add_action('cart_fees', 'demo_add_fee');\n${fn}`);
    expect(graph.getCallers(graph.getNodesByName('demo_add_fee')[0]!.id)).toHaveLength(0);
    const handler = new ToolHandler(graph);
    const callers = await handler.execute('graphcall_callers', { symbol: 'demo_add_fee' });
    expect(callers.content[0]!.text).toContain('No active callers for "demo_add_fee". Registration is commented out at fees.php:2');
    const explored = await handler.execute('graphcall_explore', { query: 'demo_add_fee' });
    expect(explored.content[0]!.text).toContain('no active callers. Registration is commented out at fees.php:2');
  });
});
