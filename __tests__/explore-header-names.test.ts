/** A file heading in an explore answer lists symbols, never an edge kind. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import GraphCall from '../src/index';
import { ToolHandler } from '../src/mcp/tools';

describe('explore file headings', () => {
  let dir: string;
  let cg: GraphCall;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'graphcall-headings-'));
    // A file too big to be shown whole, calling into a file the gather of a
    // pinned path does not hold.
    const filler = Array.from({ length: 80 }, (_, i) =>
      `export function filler${i}(value: number): number {\n  const doubled = value * 2;\n  return doubled + helper${i % 4}();\n}\n`).join('\n');
    const files: Record<string, string> = {
      'src/big.ts': `import { helper0, helper1, helper2, helper3 } from './helpers';\n${filler}`,
      'src/helpers.ts': [0, 1, 2, 3].map((i) => `export function helper${i}(): number { return ${i}; }`).join('\n') + '\n',
    };
    for (const [rel, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), text);
    }
    cg = GraphCall.initSync(dir);
    await cg.indexAll();
  }, 120_000);

  afterAll(() => {
    cg?.destroy();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('does not list an edge kind as a symbol', async () => {
    const result = await new ToolHandler(cg).execute('graphcall_explore', { query: 'src/big.ts' });
    const text = result.content?.[0]?.text ?? '';
    expect(text).toContain('**`src/big.ts`**');
    for (const heading of text.split('\n').filter((l) => l.startsWith('**`'))) {
      expect(heading).not.toMatch(/\b(calls|imports|references|instantiates|extends|implements)\(\1\)/);
    }
  });
});
