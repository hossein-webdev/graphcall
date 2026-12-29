/**
 * The ways a React screen or a WordPress script names an API path without
 * writing it out at the call.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import GraphCall from '../src/index';

const FILES: Record<string, string> = {
  'composer.json': JSON.stringify({ require: { 'laravel/framework': '^11.0' } }),
  'package.json': JSON.stringify({ name: 'app', dependencies: { react: '^18.0.0', axios: '^1.0.0' } }),
  artisan: '#!/usr/bin/env php\n',
  'routes/api.php': `<?php
use App\\Http\\Controllers\\FooController;
Route::prefix('v1')->group(function () {
    Route::get('/admin/foo', [FooController::class, 'index']);
    Route::post('/admin/foos/{foo}', [FooController::class, 'update']);
    Route::get('/things', [FooController::class, 'things']);
});
`,
  'app/Http/Controllers/FooController.php': `<?php
namespace App\\Http\\Controllers;
class FooController {
    public function index() {}
    public function update() {}
    public function things() {}
}
`,
  'plugin/lead.php': `<?php
register_rest_route('acme/v1', '/lead/verify', ['methods' => 'POST', 'callback' => 'acme_verify']);
register_rest_route('acme/v1', '/lead/send', ['methods' => 'GET', 'callback' => 'acme_send']);
register_rest_route('other/v1', '/lead/send', ['methods' => 'GET', 'callback' => 'acme_send']);
function acme_verify() {}
function acme_send() {}
`,
  'plugin/lead.js': `(function () {
  var API = window.acmeData.root;
  document.addEventListener('submit', function () {
    fetch(API + '/lead/verify', { method: 'POST' });
  });
})();
function sendLead() { var API = window.acmeData.root; return fetch(API + '/lead/send'); }
`,
  'resources/js/endpoints.ts': `export const API = {
  things: '/things',
  admin: {
    foo: { list: '/admin/foo' },
    foos: { update: (id: number) => \`/admin/foos/\${id}\` },
  },
};
`,
  'resources/js/client.ts': `import axios from 'axios';
export const client = axios.create({ baseURL: import.meta.env.VITE_API_URL });
`,
  'resources/js/screens.tsx': `import { useQuery } from '@tanstack/react-query';
import { client } from './client';
import { API } from './endpoints';

const Top = API.admin.foo;

export function loadTopAlias() { return client.get(Top.list); }
export function loadLocalAlias() {
  const A = API.admin.foo;
  return client.get(A.list);
}
export function useThings() {
  return useQuery({ queryKey: ['t'], queryFn: async () => (await client.get(API.things)).data });
}
export const thingsQuery = { queryKey: ['t'], queryFn: async () => (await client.get(API.things)).data };
export const useArrowThings = () => useQuery({ queryKey: ["t"], queryFn: async () => (await client.get<string[]>(API.things)).data });
export function saveFoo(id: number, form: FormData) { return client.post(API.admin.foos.update(id), form); }
`,
};

describe('http-client: aliases, stored arrows and a base held in a variable', () => {
  let root = '';
  let cg: GraphCall;

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-tier-alias-'));
    for (const [rel, content] of Object.entries(FILES)) {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), content);
    }
    cg = await GraphCall.init(root, { index: true });
  });

  afterAll(() => {
    cg?.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const callersOf = (route: string): string[] => {
    const to = cg.getNodesByKind('route').filter((n) => n.name === route);
    expect(to, route).toHaveLength(1);
    return cg
      .getIncomingEdges(to[0]!.id)
      .filter((e) => (e.metadata as Record<string, unknown> | undefined)?.synthesizedBy === 'http-client')
      .map((e) => cg.getNode(e.source)!.name)
      .sort();
  };

  it('follows an alias, a stored arrow and a path built by a constant function', () => {
    expect(callersOf('GET /api/v1/admin/foo')).toEqual(['loadLocalAlias', 'loadTopAlias']);
    expect(callersOf('GET /api/v1/things')).toEqual(['queryFn', 'useArrowThings', 'useThings']);
    expect(callersOf('POST /api/v1/admin/foos/{foo}')).toEqual(['saveFoo']);
  });

  it('matches a base variable to a WordPress route only when the suffix is one route', () => {
    expect(callersOf('POST /wp-json/acme/v1/lead/verify')).toEqual(['lead.js']);
    expect(callersOf('GET /wp-json/acme/v1/lead/send')).toEqual([]);
  });
});
