/** Text to find with other words beside it, a method another class has too, and a member that is not there. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import GraphCall from '../src/index';
import { ToolHandler } from '../src/mcp/tools';

const FILES: Record<string, string> = {
  'src/rows.go': 'package rows\n\ntype row struct{ id int }\n\nfunc sorter(a int) int { return a }\n',
  'src/notify.ts': "export function notifyShop(kind: string) { return kind; }\nexport function stop() {\n  notifyShop('payout:send_blocked');\n  notifyShop('Your card was saved');\n}\n",
  'src/registry.ts': `export class ShopRegistry {
  private items = new Map<string, string>();
  add(id: string, v: string) { this.items.set(id, v); }
}
export class Drawer { shut() { return 1; } shutAll() { return 2; } }
const registry = new ShopRegistry();
registry.add('a', 'b');
${Array.from({ length: 20 }, (_, i) => `const set${i} = new Set<string>(); set${i}.add('x');`).join('\n')}
`,
  'src/filler.ts': Array.from({ length: 60 }, (_, i) => `export function payoutBlocked${i}(status: number) {\n  // send the blocked payout status\n  return status + ${i};\n}`).join('\n'),
  'css/product-family.css': `/* the demo-card */
.wrap .demo-card { color: red; }
.demo-card {
  color: blue;
}
.demo-card .title,
.demo-card .price {
${Array.from({ length: 30 }, (_, i) => `  --demo-${i}: linear-gradient(90deg, red, blue);`).join('\n')}
}
${Array.from({ length: 12 }, (_, i) => `.demo-card .p${i} { color: green; }`).join('\n')}
`,
  'src/card.js': "export function drawCard(el) {\n  el.className = 'demo-card';\n}\nexport function drawWide(el) {\n  el.className = 'demo-card wide';\n}\n",
};

describe('explore with text beside a name', () => {
  let dir: string;
  let cg: GraphCall;
  const explore = async (query: string): Promise<string> => {
    const result = await new ToolHandler(cg).execute('graphcall_explore', { query });
    expect(result.isError ?? false).toBe(false);
    return result.content?.[0]?.text ?? '';
  };

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'graphcall-beside-'));
    for (const [rel, text] of Object.entries(FILES)) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), text);
    }
    cg = GraphCall.initSync(dir);
    await cg.indexAll();
  }, 120_000);

  afterAll(() => {
    cg?.destroy();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('finds an `area:action` key without quotes', async () => {
    const text = await explore('payout:send_blocked');
    expect(text).toContain('`src/notify.ts:3`');
    expect(text.length).toBeLessThan(500);
  });

  it('answers the text and the name beside it', async () => {
    for (const query of ['"payout:send_blocked" notifyShop', 'payout:send_blocked notifyShop']) {
      const text = await explore(query);
      expect(text, query).toContain('`src/notify.ts:3` in `stop`');
      expect(text, query).toContain('**`notifyShop`** (function)');
      expect(text.length, query).toBeLessThan(2500);
    }
  });

  it('uses the quoted text of a longer question, and names the files its words name', async () => {
    const text = await explore('where does "Your card was saved" show for the product family');
    expect(text).toContain('`src/notify.ts:4`');
    expect(text).toContain('Files named after the other words: `css/product-family.css`');
    expect(text.length).toBeLessThan(600);
  });

  it('answers an exact name with several plain words after it', async () => {
    const text = await explore('notifyShop status code helper payout message');
    expect(text).toContain('**`notifyShop`** (function)');
    expect(text.length).toBeLessThan(2500);
  });

  it('counts the calls of another type\'s method of the same name', async () => {
    const text = await explore('ShopRegistry add');
    expect(text).toContain("registry.add('a', 'b')");
    expect(text).toContain('20 other calls of a method named `add`');
    expect(text).not.toContain('set3.add');
  });

  it('says a class has no such member, and lists the ones it has', async () => {
    const text = await explore('ShopRegistry shut');
    expect(text).toContain('has no member `shut` of its own');
    expect(text).toContain('`add` (:3)');
    expect(text).toContain('Drawer.shut');
    expect(text.length).toBeLessThan(600);
  });

  it('shows both when the other name is one method of another class, written like code', async () => {
    const text = await explore('ShopRegistry shutAll');
    expect(text).not.toContain('has no member');
    expect(text).toContain('export class ShopRegistry');
    expect(text).toContain('shutAll() { return 2; }');
  });

  it('shows both of two plain words, one of them a type in lower case', async () => {
    const text = await explore('row sorter');
    expect(text).toContain('type row struct');
    expect(text).toContain('func sorter');
  });

  it('lists the class\'s own rule first, marks a cut one, and keeps room for the uses', async () => {
    const text = await explore('.demo-card');
    const lines = text.split('\n').filter((l) => l.startsWith('- '));
    expect(lines[0]).toContain('`css/product-family.css:3`');
    expect(lines.filter((l) => l.includes('src/card.js'))).toHaveLength(2);
    expect(lines.findIndex((l) => l.includes('src/card.js'))).toBe(lines.length - 2);
    expect(text).toContain('… (the rule ends on line 38)');
    expect(text).not.toContain('`css/product-family.css:7`');
    expect(text).toMatch(/more style rules/);
  });
});
