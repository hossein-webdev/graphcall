/**
 * `graphcall_node` for a name that does not exist shows no other symbol's body:
 * a short not-found with a "did you mean" line. A case-only difference still
 * shows the symbol, and says so.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import GraphCall from '../src/index';
import { ToolHandler } from '../src/mcp/tools';

describe('a node lookup for a name that does not exist', () => {
  let dir: string;
  let cg: GraphCall;
  const node = async (symbol: string) =>
    (await new ToolHandler(cg).execute('graphcall_node', { symbol, includeCode: true })).content?.[0]?.text ?? '';

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'graphcall-node-missing-'));
    fs.writeFileSync(path.join(dir, 'orders.ts'),
      'export function loadOrderTotals(id: string): string {\n  return "totals-body " + id;\n}\n');
    cg = GraphCall.initSync(dir);
    await cg.indexAll();
  }, 120_000);

  afterAll(() => {
    cg?.destroy();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it.each(['loadOrder', 'load_order_totals', 'loadOrderTotal'])('%s', async (symbol) => {
    const text = await node(symbol);
    expect(text).toContain(`Symbol "${symbol}" not found`);
    expect(text).toContain('Did you mean: `loadOrderTotals`');
    expect(text).not.toContain('totals-body');
  });

  it('shows the body for a difference of case only', async () => {
    const text = await node('loadordertotals');
    expect(text).toContain('showing "loadOrderTotals"');
    expect(text).toContain('totals-body');
  });
});
