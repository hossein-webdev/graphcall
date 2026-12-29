/**
 * A question about a hook answers with its listeners, however it is worded, and
 * a sentence whose only code name is unknown answers as short as the bare name.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import GraphCall from '../src/index';
import { ToolHandler } from '../src/mcp/tools';

describe('hook questions and unknown names in a sentence', () => {
  let dir: string;
  let cg: GraphCall;
  const explore = async (query: string) =>
    (await new ToolHandler(cg).execute('graphcall_explore', { query })).content?.[0]?.text ?? '';

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'graphcall-hooks-'));
    const write = (name: string, content: string) => fs.writeFileSync(path.join(dir, name), content);
    write('plugin.php', "<?php\n/**\n * Plugin Name: Demo Jobs\n */\nfunction demo_run_job($id) {\n    do_action('demo_job_failed', $id);\n}\n");
    write('listeners.php', "<?php\nadd_action('demo_job_failed', 'demo_send_alert');\n\nfunction demo_send_alert($id) {\n    error_log('job ' . $id);\n}\n");
    write('report.php', "<?php\nclass Demo_Report {\n    public function callbacks($hook) { return []; }\n    public function failed_count() { return 0; }\n}\n");
    cg = GraphCall.initSync(dir);
    await cg.indexAll();
  }, 120_000);

  afterAll(() => {
    cg?.destroy();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it.each([
    'which callbacks are hooked on demo_job_failed',
    'what listens to demo_job_failed when a job fails',
  ])('%s', async (query) => {
    const text = await explore(query);
    const listeners = text.indexOf('**Listeners** (1)');
    expect(listeners).toBeGreaterThan(-1);
    expect(listeners).toBeLessThan(text.indexOf('**Called by**'));
    expect(text).toContain('`demo_send_alert`');
    expect(text).not.toContain('Demo_Report');
    expect(text.length).toBeLessThan(1500);
  });

  it('answers a sentence about an unknown name as short as the bare name', async () => {
    const text = await explore('which callbacks hang on the demo_no_such hook');
    expect(text).toContain('**Not in the index:** `demo_no_such`');
    expect(text).not.toContain('```');
    expect(text.length).toBeLessThan(900);
  });
});
