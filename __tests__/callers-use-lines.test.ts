/**
 * One row per use, at the line of the use: a component rendered by another is
 * not also listed at the line where the parent starts.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import GraphCall from '../src/index';
import { ToolHandler } from '../src/mcp/tools';

describe('the line a render or a route use is reported at', () => {
  let dir: string;
  let cg: GraphCall;
  const run = async (tool: string, args: Record<string, unknown>) =>
    (await new ToolHandler(cg).execute(tool, args)).content?.[0]?.text ?? '';

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'graphcall-use-lines-'));
    fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"panel-app","dependencies":{"react":"18.0.0"}}\n');
    fs.writeFileSync(path.join(dir, 'Panel.tsx'), 'export function Panel() {\n  return <div>panel</div>;\n}\n');
    fs.writeFileSync(path.join(dir, 'App.tsx'), [
      "import { Panel } from './Panel';", // 1
      '',                                 // 2
      'export function Dashboard() {',    // 3
      "  const title = 'x';",             // 4
      '  return (',                       // 5
      '    <main>',                       // 6
      '      <Panel>',                    // 7
      '        {title}',                  // 8
      '      </Panel>',                   // 9
      '    </main>',                      // 10
      '  );',                             // 11
      '}',                                // 12
      '',
    ].join('\n'));
    cg = GraphCall.initSync(dir);
    await cg.indexAll();
  }, 120_000);

  afterAll(() => {
    cg?.destroy();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('is one row in explore', async () => {
    const text = await run('graphcall_explore', { query: 'Panel' });
    expect(text).toContain('`App.tsx:7`');
    expect(text).not.toContain('`App.tsx:3`');
    expect(text).not.toContain('`App.tsx:9`');
    expect(text.match(/- `Dashboard` —/g)).toHaveLength(1);
  });

  it('is the use line in callers', async () => {
    const text = await run('graphcall_callers', { symbol: 'Panel' });
    expect(text).toContain('- Dashboard (function) - App.tsx:7');
  });
});
