/**
 * GRAPHCALL_EXPLORE_MAX_CHARS is the most an explore answer may be, headings
 * and notes included; files of less weight go before a named definition is cut.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import GraphCall from '../src/index';
import { ToolHandler } from '../src/mcp/tools';

const body = (name: string, calls: string, lines: number) =>
  [`export function ${name}(total: number): number {`,
    ...Array.from({ length: lines }, (_, i) => `  total += ${i}; // ${name} step ${i} of the billing run`),
    `  return ${calls}(total);`, '}', ''].join('\n');

describe('GRAPHCALL_EXPLORE_MAX_CHARS', () => {
  let dir: string;
  let cg: GraphCall;
  const explore = async (query: string, cap: number) => {
    process.env.GRAPHCALL_EXPLORE_MAX_CHARS = String(cap);
    const result = await new ToolHandler(cg).execute('graphcall_explore', { query });
    return result.content?.[0]?.text ?? '';
  };

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'graphcall-hard-cap-'));
    for (let f = 0; f < 10; f++) {
      const imports = f < 9 ? `import { billStage${f + 1} } from './stage${f + 1}';\n` : '';
      const helpers = Array.from({ length: 6 }, (_, h) => body(`billHelper${f}x${h}`, `billStage${f}`, 8)).join('\n');
      fs.writeFileSync(
        path.join(dir, `stage${f}.ts`),
        `${imports}${body(`billStage${f}`, f < 9 ? `billStage${f + 1}` : 'Math.round', 30)}\n${helpers}`,
      );
    }
    cg = GraphCall.initSync(dir);
    await cg.indexAll();
  }, 120_000);

  afterEach(() => { delete process.env.GRAPHCALL_EXPLORE_MAX_CHARS; });

  afterAll(() => {
    cg?.destroy();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it.each([6000, 8000, 10000])('never exceeds %i characters', async (cap) => {
    for (const query of [
      'billStage0 billStage1 billStage2',
      'how does the billing run total each stage',
      'stage3.ts stage4.ts',
      'billStage5',
    ]) {
      const text = await explore(query, cap);
      expect(text.length, query).toBeLessThanOrEqual(cap);
      // Built to fit, not chopped at the end.
      expect(text, query).not.toContain('cut to fit');
    }
  });

  it('keeps the named definitions whole', async () => {
    const text = await explore('billStage0 billStage1 billStage2', 8000);
    for (const stage of [0, 1, 2]) expect(text).toContain(`// billStage${stage} step 29 of`);
  });
});
