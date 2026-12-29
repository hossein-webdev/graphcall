/**
 * A file heading in `graphcall_explore` lists each name once: no empty entry
 * (`(imports)`) and no `db(calls), db(imports)`.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import GraphCall from '../src/index';
import { ToolHandler, biasHeaderSymbols } from '../src/mcp/tools';

describe('file headings', () => {
  let dir: string;
  let cg: GraphCall;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'graphcall-headings-'));
    const write = (name: string, content: string) => fs.writeFileSync(path.join(dir, name), content);
    write('db.ts', 'export function db(table: string) { return { rows: () => [table] }; }\n');
    write('invoices.ts', ["import { db } from './db';", '', ...Array.from({ length: 12 }, (_, i) => [
      `export function loadInvoice${i}(id: string) {`,
      `  const found = db('invoice${i}').rows();`,
      ...Array.from({ length: 14 }, (_, j) => `  // step ${j} of loading the invoice record and checking it`),
      '  return found.concat(id);',
      '}',
      '',
    ]).flat()].join('\n'));
    cg = GraphCall.initSync(dir);
    await cg.indexAll();
  }, 120_000);

  afterAll(() => {
    cg?.destroy();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('names db once above the file that calls and imports it', async () => {
    const result = await new ToolHandler(cg).execute('graphcall_explore', {
      query: 'how is the invoice record loaded from the database',
    });
    const heading = (result.content?.[0]?.text ?? '').split('\n').find((l) => l.startsWith('**`invoices.ts`**'))!;
    expect(heading.match(/\bdb\(/g)).toHaveLength(1);
    expect(heading).not.toMatch(/[—,] \(\w+\)/);
  });

  it('keeps a definition over the lines that refer to it, and drops unnamed lines', () => {
    const { shown, omitted } = biasHeaderSymbols(
      ['db(calls)', 'db(imports)', 'db(function)', 'fmt(calls)', 'fmt(imports)'],
      [{ name: '', kind: 'imports', startLine: 1 }],
      10,
    );
    expect(shown.sort()).toEqual(['db(function)', 'fmt(calls)']);
    expect(omitted).toBe(0);
  });
});
