/** A lookup that only matches in another case answers it and says so. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import GraphCall from '../src/index';
import { ToolHandler } from '../src/mcp/tools';

describe('a different-case match is named as one', () => {
  let dir: string;
  let cg: GraphCall;
  const call = async (tool: string, args: Record<string, unknown>) => {
    const result = await new ToolHandler(cg).execute(tool, args);
    expect(result.isError ?? false).toBe(false);
    return result.content?.[0]?.text ?? '';
  };

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'graphcall-other-case-'));
    fs.writeFileSync(path.join(dir, 'feed.ts'), 'export function loadFeed(): number { return 1; }\nexport function show(): number { return loadFeed(); }\n');
    cg = GraphCall.initSync(dir);
    await cg.indexAll();
  }, 120_000);

  afterAll(() => {
    cg?.destroy();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it.each(['graphcall_node', 'graphcall_callers', 'graphcall_callees', 'graphcall_impact'])('%s', async (tool) => {
    expect(await call(tool, { symbol: 'loadfeed' })).toContain('no exact match for "loadfeed", showing "loadFeed"');
  });

  it('answers it', async () => {
    expect(await call('graphcall_callers', { symbol: 'LOADFEED' })).toContain('show');
  });

  it('says nothing for the exact spelling', async () => {
    expect(await call('graphcall_node', { symbol: 'loadFeed' })).not.toContain('no exact match');
    expect(await call('graphcall_callers', { symbol: 'loadFeed' })).not.toContain('no exact match');
  });
});
