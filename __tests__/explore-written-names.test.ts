/**
 * Two file stems put both files first, and a name that is only written (a
 * string a constant holds, a word in a comment) is answered as a whole, short,
 * instead of being split into words.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import GraphCall from '../src/index';
import { ToolHandler } from '../src/mcp/tools';

describe('file stems and written strings', () => {
  let dir: string;
  let cg: GraphCall;
  const explore = async (query: string) =>
    (await new ToolHandler(cg).execute('graphcall_explore', { query })).content?.[0]?.text ?? '';

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'graphcall-written-'));
    const write = (name: string, content: string) => fs.writeFileSync(path.join(dir, name), content);
    write('undo_release.py', 'def undo_release(order):\n    return order.release()\n');
    write('retry_queue.py', 'def drain(jobs):\n    return [j.run() for j in jobs]\n');
    write('other.py', Array.from({ length: 30 }, (_, i) =>
      `def release_retry_${i}(queue):\n    return queue.undo(${i})\n`).join('\n'));
    write('cases.ts', "export const CASE_LIST = [\n  'CASE-01-open',\n  'CASE-02-pending',\n];\n");
    write('shop.css', '.shop-card-title { color: red; }\n.shop-card {\n  color: var(--shop-brand);\n  margin: 0;\n}\n');
    write('card.js', "export function drawCard(el) {\n  el.className = 'shop-card';\n  el.title = 'Could not save the card.';\n}\n");
    write('note.ts', '// see zebraQueueName before changing this\nexport const pause = 5;\n');
    cg = GraphCall.initSync(dir);
    await cg.indexAll();
  }, 120_000);

  afterAll(() => {
    cg?.destroy();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('puts the files of two stems first, one of them also a symbol', async () => {
    const text = await explore('undo_release retry_queue');
    const headers = [...text.matchAll(/^\*\*`([^`]+)`\*\*|^#+ .*?`?([\w./-]+\.py)/gm)].map((m) => m[1] ?? m[2]);
    expect(headers.slice(0, 2).sort()).toEqual(['retry_queue.py', 'undo_release.py']);
  });

  it('finds an element of a constant array as a whole', async () => {
    const text = await explore('CASE-02-pending');
    expect(text).toContain('`CASE-02-pending` is not the name of any symbol');
    expect(text).toContain('`cases.ts:3` in `CASE_LIST` (constant)');
    expect(text.length).toBeLessThan(600);
  });

  it('says a name is only in a comment, and stays short', async () => {
    const text = await explore('where is zebraQueueName used');
    expect(text).toContain('`note.ts:1` (comment)');
    expect(text.length).toBeLessThan(600);
  });

  it('gives the rule of a CSS class, then who writes the class, not longer names', async () => {
    for (const query of ['.shop-card', 'shop-card', 'where is the shop-card css class used']) {
      const text = await explore(query);
      expect(text, query).toContain('`shop.css:2`: `.shop-card { color: var(--shop-brand); margin: 0; }`');
      expect(text, query).toContain('`card.js:2` in `drawCard`');
      expect(text, query).not.toContain('shop-card-title');
      expect(text.length, query).toBeLessThan(600);
    }
    expect(await explore('--shop-brand')).toContain('`shop.css:2`'.replace('2', '3'));
  });

  it('finds a quoted sentence as written', async () => {
    const text = await explore('where is "Could not save the card" shown');
    expect(text).toContain('`card.js:3` in `drawCard`');
    expect(text.length).toBeLessThan(600);
  });
});
