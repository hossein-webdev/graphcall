/** A route registered with two methods is one open route, not two identical rows. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import GraphCall from '../src/index';
import { buildWpReport } from '../src/graph/wp-report';

describe('wp-report open routes', () => {
  let dir: string;
  let cg: GraphCall;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'graphcall-wp-route-'));
    fs.writeFileSync(path.join(dir, 'acme.php'), [
      '<?php',
      '/**',
      ' * Plugin Name: Acme Routes',
      ' */',
      'function acme_run() {}',
      "register_rest_route('acme/v1', '/things', array(",
      "    array('methods' => 'GET', 'callback' => 'acme_run'),",
      "    array('methods' => 'POST', 'callback' => 'acme_run'),",
      '));',
      '',
    ].join('\n'));
    cg = GraphCall.initSync(dir);
    await cg.indexAll();
  }, 120_000);

  afterAll(() => {
    cg?.destroy();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('lists the route once', () => {
    expect(buildWpReport(cg).openRoutes.map((r) => r.name)).toEqual(['acme/v1 /things']);
  });
});
