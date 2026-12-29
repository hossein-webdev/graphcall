/**
 * One exact name with a plain word, a missing name or a wrong name beside it
 * asks about the exact name: the focused answer, not the tier's full budget.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import GraphCall from '../src/index';
import { ToolHandler } from '../src/mcp/tools';

describe('an exact name beside words that change nothing', () => {
  let dir: string;
  let cg: GraphCall;
  const explore = async (query: string) =>
    (await new ToolHandler(cg).execute('graphcall_explore', { query })).content?.[0]?.text ?? '';

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'graphcall-lone-name-'));
    fs.writeFileSync(path.join(dir, 'panel.ts'), 'export function renderPanel(title: string): string {\n  return `<section>${title}</section>`;\n}\n');
    fs.writeFileSync(path.join(dir, 'other.ts'), Array.from({ length: 30 }, (_, i) =>
      `export function renderWidget${i}(title: string): string {\n  return 'render shortcode widget ${i} ' + title;\n}\n`).join('\n'));
    cg = GraphCall.initSync(dir);
    await cg.indexAll();
  }, 120_000);

  afterAll(() => {
    cg?.destroy();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it.each(['renderPanel shortcode', 'noSuchName renderPanel', 'renderPanel retryUnpaidThings'])('%s', async (query) => {
    const alone = await explore('renderPanel');
    const text = await explore(query);
    expect(text).toContain(alone);
    expect(text).not.toContain('renderWidget');
    expect(text.length).toBeLessThan(alone.length + 800);
    const wrong = query.split(' ').find((w) => /^(noSuch|retry)/.test(w));
    if (wrong) expect(text).toContain(`**Not in the index:** \`${wrong}\``);
  });
});
