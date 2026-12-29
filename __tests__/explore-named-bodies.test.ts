/**
 * graphcall_explore for a query that names several symbols: every named
 * definition is shown, short ones whole, and whatever is cut or left out is
 * said to be.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import GraphCall from '../src/index';
import { ToolHandler } from '../src/mcp/tools';

const fn = (name: string, lines: number, calls?: string): string => [
  `export function ${name}(total: number): number {`,
  ...Array.from({ length: lines }, (_, i) => `  total += ${i}; // ${name} step ${i} of the billing run over the ledger rows`),
  calls ? `  return ${calls}(total);` : '  return total;',
  '}',
  '',
].join('\n');

describe('a long function named beside two short ones, under a cap', () => {
  let dir: string;
  let cg: GraphCall;
  const explore = async (query: string) => {
    process.env.GRAPHCALL_EXPLORE_MAX_CHARS = '8000';
    const result = await new ToolHandler(cg).execute('graphcall_explore', { query });
    return result.content?.[0]?.text ?? '';
  };

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'graphcall-named-bodies-'));
    fs.writeFileSync(path.join(dir, 'billing.ts'), `import { roundTotal } from './round';\n${fn('runBilling', 260, 'roundTotal')}`);
    fs.writeFileSync(path.join(dir, 'round.ts'), fn('roundTotal', 5));
    fs.writeFileSync(path.join(dir, 'audit.ts'), fn('auditTotal', 5));
    cg = GraphCall.initSync(dir);
    await cg.indexAll();
  }, 120_000);

  afterEach(() => { delete process.env.GRAPHCALL_EXPLORE_MAX_CHARS; });

  afterAll(() => {
    cg?.destroy();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('shows the short ones whole and says where the long one is cut', async () => {
    const text = await explore('runBilling roundTotal auditTotal');
    expect(text.length).toBeLessThanOrEqual(8000);
    for (const name of ['roundTotal', 'auditTotal']) {
      expect(text).toContain(`export function ${name}(total: number): number {`);
      for (let i = 0; i < 5; i++) expect(text).toContain(`// ${name} step ${i} of`);
    }
    expect(text).toContain('export function runBilling(');
    expect(text).toMatch(/lines \d+-\d+ of `runBilling` elided/);
    // The line where it calls another named function survives the cut.
    expect(text).toContain('return roundTotal(total);');
    expect(text).not.toMatch(/Full source/i);
  });
});
