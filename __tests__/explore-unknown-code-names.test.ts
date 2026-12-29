/**
 * A query of nothing but code names the index lacks gets a short "not in the
 * index" answer with the nearest names, never unrelated source matched on the
 * names' parts. A file stem and a constant written as a string still answer.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import GraphCall from '../src/index';
import { ToolHandler } from '../src/mcp/tools';

const FILES: Record<string, string> = {
  'src/grid.ts': 'export function renderGrid(rows: number): number { return rows; }\nexport function sortGrid(): void {}\n',
  'src/thing.ts': 'export function loadThing(): number { return 1; }\nexport function retryPaidThings(): number { return loadThing(); }\n',
  'jobs/undo_release.py': 'def revert_tag():\n    return 1\n',
};

describe('explore for code names the index does not have', () => {
  let dir: string;
  let cg: GraphCall;
  const explore = async (query: string) => {
    const result = await new ToolHandler(cg).execute('graphcall_explore', { query });
    expect(result.isError ?? false).toBe(false);
    return result.content?.[0]?.text ?? '';
  };

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'graphcall-unknown-names-'));
    for (const [rel, text] of Object.entries(FILES)) {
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

  it.each(['zzqq-ar-grid', 'retryUnpaidThings', 'who calls retryUnpaidThings', 'zzqq_grid Zzqq.frobnicate'])(
    '%s → a note and near names, no source',
    async (query) => {
      const text = await explore(query);
      expect(text).toContain('**Not in the index:**');
      expect(text).not.toContain('```');
      expect(text.length).toBeLessThan(900);
    },
  );

  it('offers the nearest names', async () => {
    expect(await explore('retryUnpaidThings')).toContain('`retryPaidThings`');
  });

  it('takes a file stem for the file', async () => {
    const text = await explore('undo_release');
    expect(text).toContain('def revert_tag');
    expect(text).not.toContain('Not in the index');
  });

  it('keeps the general answer for a question in words', async () => {
    expect(await explore('how is a thing loaded')).toContain('loadThing');
  });
});
