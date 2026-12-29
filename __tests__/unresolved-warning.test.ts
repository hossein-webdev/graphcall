/** callers / impact say when unresolved references mean the list may be incomplete (upstream #3867). */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { GraphCall } from '../src';
import { ToolHandler } from '../src/mcp/tools';
import { initGrammars, loadAllGrammars } from '../src/extraction/grammars';

const BIN = path.resolve(__dirname, '../dist/bin/graphcall.js');
const WARNING = 'This list may be incomplete: 1 unresolved reference to the name "plan"';

let tmpDir: string;
let cg: GraphCall;
let handler: ToolHandler;

const mcp = async (tool: string, symbol: string): Promise<string> =>
  (await handler.execute(tool, { symbol })).content?.[0]?.text ?? '';

const cli = (args: string[]): string => {
  const run = spawnSync(process.execPath, [BIN, ...args, '-p', tmpDir], {
    encoding: 'utf-8',
    env: { ...process.env, GRAPHCALL_NO_DAEMON: '1', GRAPHCALL_WASM_RELAUNCHED: '1', NO_COLOR: '1' },
  });
  expect(run.status).toBe(0);
  return args.includes('--json') ? run.stdout : run.stdout + run.stderr;
};

beforeAll(async () => {
  await initGrammars();
  await loadAllGrammars();
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-3867-'));
  fs.writeFileSync(
    path.join(tmpDir, 'lib.ts'),
    'export class Planner { plan(): void {} }\nexport function clean(): void {}\nexport function use(): void { clean(); }\n',
  );
  // An untyped receiver: resolution can't say which `plan` this is.
  fs.writeFileSync(path.join(tmpDir, 'dyn.js'), 'export function run(x) { x.plan(); }\n');
  cg = GraphCall.initSync(tmpDir);
  await cg.indexAll();
  handler = new ToolHandler(cg);
});

afterAll(() => {
  cg.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('incomplete-list warning', () => {
  it.each(['graphcall_callers', 'graphcall_impact'])('%s warns only with evidence', async (tool) => {
    expect(await mcp(tool, 'plan')).toContain(WARNING);
    expect(await mcp(tool, 'clean')).not.toContain('may be incomplete');
  });

  it.each(['callers', 'impact'])('CLI %s warns in text and --json only with evidence', (command) => {
    expect(cli([command, 'plan'])).toContain(WARNING);
    expect(JSON.parse(cli([command, 'plan', '--json'])).incomplete.unresolvedReferences).toBe(1);
    expect(cli([command, 'clean'])).not.toContain('may be incomplete');
    expect(JSON.parse(cli([command, 'clean', '--json']))).not.toHaveProperty('incomplete');
  });
});
