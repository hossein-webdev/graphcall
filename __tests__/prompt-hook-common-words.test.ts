import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { GraphCall } from '../src';

/** The hook as Claude Code runs it, on the built CLI. */
describe('prompt hook: common words alone add no context', () => {
  let dir: string;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-words-'));
    fs.writeFileSync(path.join(dir, 'app.js'), [
      'function updateLinks() {}',
      'function userList() {}',
      'function checkoutInvoice() { updateLinks(); }',
    ].join('\n'));
    const cg = await GraphCall.init(dir, { silent: true });
    await cg.indexAll();
    cg.close();
  });
  afterAll(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  const hook = (prompt: string) => spawnSync(
    process.execPath,
    [path.resolve(__dirname, '../dist/bin/graphcall.js'), 'prompt-hook'],
    {
      input: JSON.stringify({ prompt, cwd: dir }),
      encoding: 'utf8',
      env: { ...process.env, DO_NOT_TRACK: '1', GRAPHCALL_NO_DAEMON: '1' },
    },
  ).stdout;

  it.each([
    'how can we improve this? what links does it lack and will it update on its own',
    'how does a user get the list',
    'we could improve the links and update the user list',
  ])('adds nothing for %j', (prompt) => {
    expect(hook(prompt)).toBe('');
  });

  it.each([
    'how does the checkout work',
    'how does updateLinks work',
    'where is the invoice created',
  ])('still adds context for %j', (prompt) => {
    expect(hook(prompt)).toContain('<graphcall_context');
  });
});
