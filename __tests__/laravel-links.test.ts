/**
 * Links a Laravel app depends on that no plain call spells out. Each case
 * indexes a small project for real and reads the edges back.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { GraphCall } from '../src';
import { wordpressFixture } from './wordpress-fixture';

const project = wordpressFixture();
beforeEach(project.setup);
afterEach(project.teardown);

/** Every edge of one kind as `source -> target`; `withFile` prefixes each end with its file. */
async function edges(kind: string = 'calls', withFile = false): Promise<string[]> {
  const indexed = GraphCall.isInitialized(project.dir());
  const cg = indexed ? await GraphCall.open(project.dir()) : await GraphCall.init(project.dir(), { silent: true });
  if (!indexed) await cg.indexAll();
  const rows = (cg as any).db.db
    .prepare(
      `SELECT s.qualified_name sq, s.name sn, s.kind sk, s.file_path sf,
              t.qualified_name tq, t.name tn, t.kind tk, t.file_path tf
       FROM edges e JOIN nodes s ON s.id = e.source JOIN nodes t ON t.id = e.target WHERE e.kind = ?`,
    )
    .all(kind) as Record<string, string>[];
  cg.close?.();
  const label = (k: string, name: string, qualified: string, file: string) =>
    (withFile ? `${file} ` : '') + (k === 'method' ? qualified : name);
  return rows.map((r) => `${label(r.sk!, r.sn!, r.sq!, r.sf!)} -> ${label(r.tk!, r.tn!, r.tq!, r.tf!)}`).sort();
}

describe('a Laravel app in a subfolder of the repo', () => {
  /** An app under `prefix` with a route file, an api route file and a `UserController`. */
  function app(prefix: string) {
    project.write(`${prefix}artisan`, '#!/usr/bin/env php\n');
    project.write(`${prefix}app/Http/Controllers/UserController.php`, `<?php
namespace App\\Http\\Controllers;

class UserController {
  public function index() { return []; }
  public function show() { return []; }
}
`);
    project.write(`${prefix}routes/web.php`, `<?php
use App\\Http\\Controllers\\UserController;

Route::get('/users', [UserController::class, 'index']);
Route::get('/users/one', 'UserController@show');
Route::resource('people', UserController::class);
`);
    project.write(`${prefix}routes/api.php`, `<?php
Route::get('/ping', fn () => 'pong');
`);
  }

  it('has routes, linked to its own controller and mounted under its own /api', async () => {
    app('apps/shop/');
    app('apps/admin/');
    const links = (await edges('references', true)).filter((e) => e.includes('routes/web.php'));
    for (const prefix of ['apps/shop/', 'apps/admin/']) {
      const mine = links.filter((e) => e.startsWith(`${prefix}routes/`));
      expect(mine.length).toBeGreaterThanOrEqual(2);
      expect(mine.every((e) => e.includes(`-> ${prefix}app/Http/Controllers/UserController.php`))).toBe(true);
      expect(mine.some((e) => e.includes('GET /users ->') && e.endsWith('UserController::index'))).toBe(true);
      expect(mine.some((e) => e.endsWith('UserController::show'))).toBe(true);
    }
    const names = await routeNames();
    expect(names.filter((n) => n === 'GET /api/ping')).toHaveLength(2);
  });

  it('does not borrow the other app\'s controller', async () => {
    app('apps/shop/');
    project.write('apps/admin/artisan', '');
    project.write('apps/admin/routes/web.php', `<?php
Route::get('/users', 'UserController@index');
Route::resource('people', 'UserController');
`);
    const links = await edges('references', true);
    expect(links.filter((e) => e.startsWith('apps/admin/'))).toEqual([]);
    const imported = await edges('imports', true);
    expect(imported.filter((e) => e.startsWith('apps/admin/') && e.includes('apps/shop/'))).toEqual([]);
  });
});

async function routeNames(): Promise<string[]> {
  const cg = await GraphCall.open(project.dir());
  const rows = (cg as any).db.db.prepare(`SELECT name FROM nodes WHERE kind = 'route'`).all() as { name: string }[];
  cg.close?.();
  return rows.map((r) => r.name);
}
