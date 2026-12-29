/** `[__CLASS__, 'm']` and its sibling spellings link the enclosing class's method. */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { GraphCall } from '../src';

describe('PHP array callbacks on the enclosing class', () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'php-wp-array-')); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  it('links every spelling to the method of this class only', async () => {
    fs.writeFileSync(path.join(dir, 'admin.php'), `<?php
class Demo_Admin {
    public function register() {
        add_action('a', [__CLASS__, 'one']);
        add_action('b', [self::class, 'two']);
        add_action('c', array($this, 'three'));
        add_action('d', array(static::class, 'four'));
    }
    public static function one() {}
    public static function two() {}
    public function three() {}
    public static function four() {}
}
class Demo_Other { public static function one() {} }
`);
    const cg = await GraphCall.init(dir, { silent: true });
    await cg.indexAll();
    const rows = (cg as any).db.db
      .prepare(
        `SELECT t.qualified_name q FROM edges e JOIN nodes s ON s.id = e.source JOIN nodes t ON t.id = e.target
         WHERE s.name = 'register' AND e.kind = 'references'`,
      )
      .all() as { q: string }[];
    cg.close?.();
    expect(rows.map((r) => r.q).sort()).toEqual(
      ['four', 'one', 'three', 'two'].map((m) => `Demo_Admin::${m}`),
    );
  });
});
