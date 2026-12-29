/**
 * A React client names its paths in a constant object and takes its base URL,
 * prefix included, from the environment. The Laravel routes in the same
 * repository are still the ones it calls.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import GraphCall from '../src/index';

const FILES: Record<string, string> = {
  'composer.json': JSON.stringify({ require: { 'laravel/framework': '^11.0' } }),
  'package.json': JSON.stringify({ name: 'app', dependencies: { react: '^18.0.0', axios: '^1.0.0' } }),
  'artisan': '#!/usr/bin/env php\n',
  'routes/api.php': `<?php
use App\\Http\\Controllers\\InvoiceController;
Route::prefix('v1')->group(function () {
    Route::get('/invoices', [InvoiceController::class, 'index']);
    Route::post('/invoices', [InvoiceController::class, 'store']);
    Route::get('/invoices/{invoice}', [InvoiceController::class, 'show']);
    Route::get('/invoices/{invoice}/pdf', [InvoiceController::class, 'pdf']);
    Route::get('/reports', [InvoiceController::class, 'reports']);
    Route::apiResource('clients', InvoiceController::class);
});
`,
  'routes/web.php': `<?php
use App\\Http\\Controllers\\InvoiceController;
Route::get('/reports', [InvoiceController::class, 'reportsPage']);
`,
  'app/Http/Controllers/InvoiceController.php': `<?php
namespace App\\Http\\Controllers;
class InvoiceController {
    public function index() {}
    public function store() {}
    public function show() {}
    public function pdf() {}
    public function reports() {}
    public function reportsPage() {}
}
`,
  'resources/js/endpoints.ts': `const ROOT = '/invoices';
export const API = {
  invoices: '/invoices',
  reports: '/reports',
  billing: { list: ROOT },
  invoice: (id: number) => \`/invoices/\${id}\`,
  invoicePdf: (id: number): string => \`\${ROOT}/\${id}/pdf\`,
} as const;
`,
  'resources/js/client.ts': `import axios from 'axios';
const BASE_URL = import.meta.env.VITE_API_URL;
const apiClient = axios.create({ baseURL: BASE_URL, timeout: 5000 });
export default apiClient;
export const prefixed = axios.create({ baseURL: import.meta.env.VITE_HOST + '/api/v1' });
export const fallback = axios.create({ baseURL: import.meta.env.VITE_API ?? 'http://localhost:8000/api/v1' });
`,
  'resources/js/screens.tsx': `import apiClient, { prefixed, fallback } from './client';
import { API } from './endpoints';

export function loadInvoices() { return apiClient.get(API.invoices); }
export function saveInvoice(body: object) { return apiClient.post(API.invoices, body); }
export function loadInvoice(id: number) { return apiClient.get(API.invoice(id)); }
export function loadPdf(id: number) { return apiClient.get(API.invoicePdf(id)); }
export function loadNested() { return apiClient.get(API.billing.list); }
export function loadTemplate(id: number) { return apiClient.get(\`\${API.invoices}/\${id}\`); }
export function loadPrefixed() { return prefixed.get(API.invoices); }
export function loadFallback() { return fallback.get('/invoices'); }
export function removeClient(id: number) { return apiClient.delete(\`/clients/\${id}\`); }
export function loadReports() { return apiClient.get(API.reports); }
export function loadConcat(id: number) { return apiClient.get(API.invoices + id); }
`,
};

describe('http-client: paths named in constants, behind a base URL from env', () => {
  let root = '';
  let cg: GraphCall;

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-tier-constants-'));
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

  const reached = (name: string): string[] => {
    const from = cg.getNodesByKind('function').filter((n) => n.name === name);
    expect(from, name).toHaveLength(1);
    return cg
      .getOutgoingEdges(from[0]!.id)
      .filter((e) => (e.metadata as Record<string, unknown> | undefined)?.synthesizedBy === 'http-client')
      .map((e) => cg.getNode(e.target)!.name);
  };

  it.each([
    ['loadInvoices', 'GET /api/v1/invoices'],
    ['saveInvoice', 'POST /api/v1/invoices'],
    ['loadInvoice', 'GET /api/v1/invoices/{invoice}'],
    ['loadPdf', 'GET /api/v1/invoices/{invoice}/pdf'],
    ['loadNested', 'GET /api/v1/invoices'],
    ['loadTemplate', 'GET /api/v1/invoices/{invoice}'],
    ['loadPrefixed', 'GET /api/v1/invoices'],
    ['loadFallback', 'GET /api/v1/invoices'],
    ['removeClient', 'resource:api/v1/clients'],
  ])('%s calls %s', (from, route) => {
    expect(reached(from)).toEqual([route]);
  });

  it('links nothing where two prefixes serve the tail, or the path is half read', () => {
    expect(reached('loadReports')).toEqual([]);
    expect(reached('loadConcat')).toEqual([]);
  });
});
