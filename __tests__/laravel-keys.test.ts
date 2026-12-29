/** Laravel config, env, cache and project-named keys are nodes their readers and writers link to; never their values. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import GraphCall from '../src/index';
import { ToolHandler } from '../src/mcp/tools';
import { clearProjectConfigCache } from '../src/project-config';

const SECRET = 'sk-live-DO-NOT-LEAK-7c1d9b';

const FILES: Record<string, string> = {
  'composer.json': JSON.stringify({ require: { 'laravel/framework': '^11.0' } }),
  'graphcall.json': JSON.stringify({ keyMethods: { read: ['SettingsService::get'], write: ['SettingsService::set'] } }),
  'config/billing.php': `<?php
return [
    'secret' => env('BILLING_SECRET', '${SECRET}'),
];
`,
  'app/Services/Billing.php': `<?php
namespace App\\Services;

use Illuminate\\Support\\Facades\\Cache;
use Illuminate\\Support\\Facades\\Config;

class Billing {
    public function charge($id) {
        $key = config('billing.secret', '${SECRET}');
        $rate = Config::get('billing.rate');
        // config('billing.commented')
        config($id);
        config("billing.{$id}");
        Cache::get('billing.lock.' . $id);
        return Cache::remember('billing.total', 60, fn () => 1);
    }
    public function configure() {
        config(['billing.rate' => '${SECRET}', 'billing.mode' => 'test']);
        Config::set('billing.secret', '${SECRET}');
        Cache::store('redis')->forget('billing.total');
        cache()->put('billing.seen', '${SECRET}');
    }
    public function settings() {
        SettingsService::set('invoice_footer', '${SECRET}');
        return app(SettingsService::class)->get('invoice_footer');
    }
}
`,
};

FILES['app/Http/Mail.php'] = `<?php
namespace App\\Http;

use App\\Services\\SettingsService;

class Mail {
    private $old;
    public function __construct(private SettingsService $settings, SettingsService $old) { $this->old = $old; }
    public function typed(SettingsService $s) { return $s->get('mail_from'); }
    public function injected() { return $this->settings->get('mail_name'); }
    public function assigned() { return $this->old->get('mail_sign'); }
    public function other(Request $s) { return $s->get('request_field'); }
    public function untyped($s) { return $s->get('unknown_field'); }
}
`;

describe('Laravel keys', () => {
  let root = '';
  let cg: GraphCall;

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-laravel-keys-'));
    for (const [rel, content] of Object.entries(FILES)) {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), content);
    }
    clearProjectConfigCache();
    cg = await GraphCall.init(root, { index: true });
  });

  afterAll(() => {
    cg?.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const keys = () => cg.getNodesByKind('constant').filter((n) => n.id.startsWith('constant:wp-data:'));
  const access = (key: string): string[] =>
    keys()
      .filter((n) => n.name === key)
      .flatMap((n) => cg.getCallSites(n.id, 'callers'))
      .map((row) => `${row.node.name} ${String(row.edges[0]!.metadata!.access)}`)
      .sort();

  it('reads a key from a typed or injected receiver only', () => {
    expect(access('mail_from')).toEqual(['typed reads']);
    expect(access('mail_name')).toEqual(['injected reads']);
    expect(access('mail_sign')).toEqual(['assigned reads']);
    expect(keys().filter((n) => /_field$/.test(n.name))).toEqual([]);
  });

  it('lists the readers and writers of each literal key', () => {
    expect([...new Set(keys().map((n) => n.name))].sort()).toEqual([
      'BILLING_SECRET', 'billing.mode', 'billing.rate', 'billing.secret', 'billing.seen', 'billing.total', 'invoice_footer',
      'mail_from', 'mail_name', 'mail_sign',
    ]);
    expect(access('BILLING_SECRET')).toEqual(['billing.php reads']);
    expect(access('billing.secret')).toEqual(['charge reads', 'configure writes']);
    expect(access('billing.rate')).toEqual(['charge reads', 'configure writes']);
    expect(access('billing.total')).toEqual(['charge reads and writes', 'configure writes']);
    expect(access('billing.seen')).toEqual(['configure writes']);
    expect(access('invoice_footer')).toEqual(['settings reads and writes']);
  });

  it('never puts a value in a node, an edge or an answer about a key', async () => {
    const handler = new ToolHandler(cg);
    for (const node of keys()) {
      expect(JSON.stringify(node)).not.toContain(SECRET);
      expect(JSON.stringify(cg.getIncomingEdges(node.id))).not.toContain(SECRET);
      expect(await cg.getCode(node.id)).toBe(node.signature);
    }
    for (const symbol of ['BILLING_SECRET', 'billing.seen']) {
      for (const [tool, args] of [['graphcall_node', { symbol, includeCode: true }], ['graphcall_explore', { query: symbol }]] as const) {
        const answer = await handler.execute(tool, args);
        expect(answer.content[0]!.text, tool).toContain(symbol);
        expect(answer.content[0]!.text, tool).not.toContain(SECRET);
      }
    }
  });

  it('keeps the keys through a sync of the file that names them', async () => {
    const file = path.join(root, 'app/Services/Billing.php');
    fs.appendFileSync(file, `function billing_mode() { return config('billing.mode'); }\n`);
    await cg.sync();
    expect(access('billing.mode')).toEqual(['billing_mode reads', 'configure writes']);
    expect(access('billing.secret')).toEqual(['charge reads', 'configure writes']);
  });
});
