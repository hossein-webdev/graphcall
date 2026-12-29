import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { GraphCall } from '../src';

describe('a browser profile inside a project', () => {
  let dir = '';
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('is not indexed', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-profile-'));
    const write = (rel: string) => {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), 'function boot() {}\n');
    };
    write('app.js');
    write('tmp-profile/Default/Extensions/abc/1.0/bundle.js');
    const cg = await GraphCall.init(dir, { silent: true });
    await cg.indexAll();
    expect(cg.getFiles().map((f) => f.path)).toEqual(['app.js']);
    cg.close();
  });
});
