/**
 * One method that fires a hook several times is listed once, with every line it
 * fires from: from the hook and from the listener.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import GraphCall from '../src/index';
import { ToolHandler } from '../src/mcp/tools';

describe('callers of a hook fired several times by one method', () => {
  let dir: string;
  let cg: GraphCall;
  const callers = async (symbol: string) =>
    (await new ToolHandler(cg).execute('graphcall_callers', { symbol })).content?.[0]?.text ?? '';

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'graphcall-hook-repeat-'));
    fs.writeFileSync(path.join(dir, 'p.php'), [
      '<?php',
      '/**',
      ' * Plugin Name: Acme Repeat',
      ' */',
      'function acme_on_fail() {}',
      "add_action('acme_failed', 'acme_on_fail');",
      '',
      'class Acme_Runner {',
      '    public function run($a) {',
      "        do_action('acme_failed', 1);",
      "        // do_action('acme_failed', 0);",
      "        do_action('acme_failed', 2);",
      '    }',
      '}',
      '',
    ].join('\n'));
    cg = GraphCall.initSync(dir);
    await cg.indexAll();
  }, 120_000);

  afterAll(() => {
    cg?.destroy();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it.each(['acme_failed', 'acme_on_fail'])('%s', async (symbol) => {
    expect(await callers(symbol)).toContain('p.php:10, 12');
  });
});
