/**
 * An answer built from edges says "these are all the places" only when that is
 * so: every place listed, and no other indexed line writing the name.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import GraphCall from '../src/index';
import { ToolHandler } from '../src/mcp/tools';

describe('what an answer claims to list', () => {
  let dir: string;
  let cg: GraphCall;
  const explore = async (query: string) =>
    (await new ToolHandler(cg).execute('graphcall_explore', { query })).content?.[0]?.text ?? '';

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'graphcall-mentions-'));
    const files: Record<string, string> = {
      'price.ts': 'export function roundPrice(value: number): number {\n  return Math.round(value);\n}\n',
      'cart.ts': "import { roundPrice } from './price';\nexport function cartTotal(value: number): number {\n  return roundPrice(value);\n}\n",
      'notes.ts': "export const HELP = 'call roundPrice before showing a total';\n",
      'tax.ts': 'export function roundTax(value: number): number {\n  return Math.round(value);\n}\n',
      'bill.ts': "import { roundTax } from './tax';\nexport function billTotal(value: number): number {\n  return roundTax(value);\n}\n",
      'fee.ts': 'export function roundFee(value: number): number {\n  return Math.round(value);\n}\n',
      'fees.ts': "import { roundFee } from './fee';\n"
        + Array.from({ length: 60 }, (_, i) => `export function fee${i}(v: number): number {\n  return roundFee(v + ${i});\n}\n`).join(''),
    };
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
    cg = GraphCall.initSync(dir);
    await cg.indexAll();
  }, 120_000);

  afterAll(() => {
    cg?.destroy();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('lists the lines that write the name with no link, and claims no completeness', async () => {
    const text = await explore('roundPrice');
    expect(text).not.toContain('These are all');
    expect(text).not.toContain('Treat this as the grep');
    expect(text).toContain('`notes.ts:1`');
  });

  it('says they are all the places when nothing else writes the name', async () => {
    const text = await explore('roundTax');
    expect(text).toContain('that refer');
    expect(text).toContain('Treat this as the grep');
  });

  it('does not say so when the list was cut', async () => {
    const text = await explore('roundFee');
    expect(text).toContain('more site');
    expect(text).not.toContain('These are all');
    expect(text).not.toContain('Treat this as the grep');
  });
});
