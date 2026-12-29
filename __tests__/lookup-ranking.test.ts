/**
 * A search for a route finds the route, not every function named `get`, and a
 * name that test stubs share lists the real definition first.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import GraphCall from '../src/index';
import { ToolHandler } from '../src/mcp/tools';

describe('ranking of lookups', () => {
  let dir: string;
  let cg: GraphCall;
  const tool = async (name: string, args: Record<string, unknown>) =>
    (await new ToolHandler(cg).execute(name, args)).content?.[0]?.text ?? '';

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'graphcall-ranking-'));
    const write = (name: string, content: string) => {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), content);
    };
    write('package.json', '{"dependencies":{"express":"4.0.0"}}\n');
    write('src/server.ts', "import express from 'express';\nimport { listFoos } from './foos';\nconst app = express();\napp.get('/v1/foos', listFoos);\n");
    write('src/foos.ts', 'export function listFoos(): string[] { return []; }\nexport function get(key: string): string { return key; }\n');
    write('src/send.ts', "export function sendInvoice(id: string): string { return id; }\nexport function bill(): string { return sendInvoice('a'); }\n");
    for (let i = 0; i < 12; i++) {
      write(`__tests__/stub${i}.test.ts`, `export function sendInvoice(): void {}\nexport function get(): number { return ${i}; }\nsendInvoice();\n`);
    }
    cg = GraphCall.initSync(dir);
    await cg.indexAll();
  }, 120_000);

  afterAll(() => {
    cg?.destroy();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it.each(['GET /v1/foos', 'get /v1/foos'])('search %s lists the route first', async (query) => {
    const text = await tool('graphcall_search', { query });
    const first = text.split('\n').find((line) => /\((route|function|method)\)/.test(line));
    expect(first).toContain('GET /v1/foos');
    expect(first).toContain('(route)');
  });

  it('callers ranks the product definition above the test stubs', async () => {
    const text = await tool('graphcall_callers', { symbol: 'sendInvoice' });
    const first = text.split('\n').find((line) => /^\*\*.*\(function\)/.test(line));
    expect(first).toContain('src/send.ts');
  });
});
