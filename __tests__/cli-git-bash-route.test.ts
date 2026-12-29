/** A route Git Bash rewrote into a path under its install folder is searched as the route. */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import * as path from 'path';
import { GraphCall } from '../src';
import { wordpressFixture } from './wordpress-fixture';

const BIN = path.resolve(__dirname, '../dist/bin/graphcall.js');
const REWRITTEN = 'C:/Program Files/Git/wp-json/acme/v1/tabs';

describe('a route rewritten by Git Bash', () => {
  const fx = wordpressFixture();
  beforeEach(fx.setup);
  afterEach(fx.teardown);

  const run = (...args: string[]) =>
    spawnSync(process.execPath, [BIN, ...args, '-p', fx.dir()], {
      encoding: 'utf-8',
      env: { ...process.env, MSYSTEM: 'MINGW64', GRAPHCALL_NO_DAEMON: '1', GRAPHCALL_WASM_RELAUNCHED: '1' },
    });

  it('is found by query and explore', async () => {
    fx.write('plugin.php', "<?php\nfunction acme_tabs() {}\nregister_rest_route('acme/v1', '/tabs', ['callback' => 'acme_tabs']);\n");
    const cg = await GraphCall.init(fx.dir(), { silent: true });
    await cg.indexAll();
    cg.close();

    const query = run('query', REWRITTEN);
    expect(query.stderr).toContain('searching for /wp-json/acme/v1/tabs');
    expect(query.stdout).toContain('GET /wp-json/acme/v1/tabs');

    const explore = run('explore', REWRITTEN);
    expect(explore.stdout).toContain('Flow from `GET /wp-json/acme/v1/tabs`');
    expect(explore.stdout).toContain('- acme_tabs');
    expect(explore.stdout).not.toContain('Program Files');
  });
});
