import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { GraphCall } from '../src';

/**
 * The hook as Claude Code runs it, on the built CLI. The index is made to hold
 * what a real one does: ordinary English words scattered through symbol names.
 */
describe('prompt hook: ordinary words add no source', () => {
  let dir: string;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-words-'));
    const names = [
      'updateLinks', 'userList', 'findMissingImages', 'reportMissingFields', 'sessionToken', 'startSession',
      'formatMessage', 'queueMessage', 'approvedOrders', 'listApproved', 'installedVersion', 'applyFixes',
      'registerHooks', 'countCallers', 'buildContext', 'retryFailed', 'pushQueue', 'addedRows',
      'wordpressSettings', 'loadWordpressPosts', 'addDeliveryFee',
      'checkoutInvoice', 'sendInvoice', 'contractorProfile', 'balanceSheet', 'refreshBalance',
    ];
    fs.writeFileSync(path.join(dir, 'app.js'), names.map((n) => `function ${n}() {}`).join('\n'));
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
  const source = 'Structural context from GraphCall';

  const pasted = '<pasted_content id="a1">\nadded the delivery fee at checkout, push failed, how missing\n</pasted_content id="a1">';

  it.each([
    'so finally how could this help you now with this update ? the missing WordPress links are fixed here',
    'how can we improve this? what links does it lack and will it update on its own',
    'Your message to another session was approved and released to that session',
    'how is it going with the installed fixes, any failed push or missing session message?',
  ])('adds no source for %j', (prompt) => {
    expect(hook(prompt)).not.toContain(source);
  });

  it.each([
    '[Cross-session delivery notice] Your message to another session was approved and released to that session',
    'how does a user get the list',
    pasted,
    `how is it\n${pasted}`,
  ])('adds nothing at all for %j', (prompt) => {
    expect(hook(prompt)).toBe('');
  });

  it.each([
    'how is the delivery fee calculated at checkout',
    'how does updateLinks work',
    `how does sendInvoice work\n${pasted}`,
  ])('adds source for %j', (prompt) => {
    expect(hook(prompt)).toContain(source);
  });

  it('gives only the short list when single words match', () => {
    const out = hook('where do we save the contractor invoice balance');
    expect(out).not.toContain(source);
    expect(out).toContain('symbols matching this request');
  });
});
