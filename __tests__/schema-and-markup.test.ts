import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { GraphCall } from '../src';
import { extractSchema, htmlScripts } from '../src/extraction/schema-extractor';

let dir: string;
let cg: GraphCall | null = null;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'graphcall-schema-')); });
afterEach(() => { cg?.close(); cg = null; fs.rmSync(dir, { recursive: true, force: true }); });

async function index(files: Record<string, string>): Promise<GraphCall> {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  cg = await GraphCall.init(dir, { silent: true });
  await cg.indexAll();
  return cg;
}
const named = (g: GraphCall, name: string) => g.getNodesByName(name).filter((n) => n.kind !== 'file' && n.kind !== 'import');
const callers = (g: GraphCall, id: string) => g.getCallers(id).map((c) => c.node.name).sort();

describe('scripts in an HTML page', () => {
  it('reads them at their own lines, with the event attributes that call them', async () => {
    const g = await index({
      'page.html': [
        '<html><head><style>.a{}</style>',
        '<script type="application/ld+json">{"notCode": call()}</script>',
        '<!-- <script>function commentedOut() {}</script> -->',
        '<script>',
        'function savePage() { drawTotal(); }',
        '</script></head>',
        '<body><button class="x" onclick="savePage()">Save</button>',
        '<script>function drawTotal() {}</script></body></html>',
      ].join('\n'),
      'empty.html': '<p>No script</p>',
    });
    const [save] = named(g, 'savePage');
    expect([save!.kind, save!.startLine, save!.language]).toEqual(['function', 5, 'javascript']);
    expect(callers(g, save!.id)).toEqual(['page.html']);
    expect(callers(g, named(g, 'drawTotal')[0]!.id)).toEqual(['savePage']);
    expect(named(g, 'commentedOut')).toEqual([]);
    expect(g.getFiles().map((f) => `${f.path} ${f.language}`).sort()).toEqual(['empty.html html', 'page.html html']);
  });

  it('keeps every offset, and costs in proportion to the page', () => {
    const page = `<p onclick='go("é")'>x</p>\r\n<script>go()</script>`;
    const scripts = htmlScripts(page)!;
    expect(scripts.indexOf('go()')).toBe(page.indexOf('go()'));
    expect(scripts.indexOf('go("é")')).toBe(page.indexOf('go("é")'));
    const started = Date.now();
    htmlScripts('<script '.repeat(200_000));
    htmlScripts('<script>a</script>'.repeat(100_000));
    expect(Date.now() - started).toBeLessThan(5000);
  });
});

describe('Prisma', () => {
  it('links a client call to its model, and a model to the models its fields name', async () => {
    const g = await index({
      'prisma/schema.prisma': 'model User {\n  id Int @id\n  orders ShopOrder[] // Fake\n}\n\nmodel ShopOrder {\n  id Int @id\n  owner User @relation(fields: [id], references: [id])\n  state State\n}\n\nenum State {\n  OPEN\n}\n',
      'src/orders.ts': [
        "import { prisma } from './db';",
        'export async function addOrder() { return prisma.shopOrder.create({ data: {} }); }',
        'export async function listOrders(tx: any) { return tx.shopOrder.findMany(); }',
        'export function other(cart: any) { return cart.shopOrder.render(); }',
      ].join('\n'),
      'src/db.ts': 'export const prisma: any = {};\n',
    });
    const [order] = named(g, 'ShopOrder');
    expect([order!.kind, order!.startLine, order!.endLine]).toEqual(['class', 6, 10]);
    expect(callers(g, order!.id)).toEqual(['User', 'addOrder', 'listOrders']);
    expect(callers(g, named(g, 'State')[0]!.id)).toEqual(['ShopOrder']);
  });
});

describe('SQL', () => {
  it('finds tables, views and routines, whatever their quoting and bodies', () => {
    const sql = [
      '-- CREATE TABLE not_this (id int);',
      'CREATE TABLE IF NOT EXISTS `shop`.`orders` (',
      "  note varchar(9) DEFAULT 'a;b',",
      '  user_id int REFERENCES public.people(id)',
      ');',
      'CREATE OR REPLACE FUNCTION add_order() RETURNS void AS $$',
      'BEGIN; CREATE TABLE inner_one (id int); END;',
      '$$ LANGUAGE plpgsql;',
      'DELIMITER //',
      'CREATE PROCEDURE close_order() BEGIN SELECT 1; SELECT 2;',
      'END //',
      'DELIMITER ;',
      "INSERT INTO orders VALUES ('CREATE TABLE fake (id int)');",
      'CREATE VIEW open_orders AS SELECT 1;',
    ].join('\n');
    const { nodes, unresolvedReferences } = extractSchema('a.sql', sql, 'sql');
    expect(nodes.slice(1).map((n) => `${n.kind} ${n.name} ${n.startLine}-${n.endLine}`)).toEqual([
      'struct orders 2-5', 'function add_order 6-8', 'function close_order 10-11', 'struct open_orders 14-14',
    ]);
    expect(unresolvedReferences.map((r) => `${r.referenceName}:${r.line}`)).toEqual(['people:4']);
  });

  it('links a foreign key to its table in another file, never to code with the same name', async () => {
    const g = await index({
      '1.sql': 'CREATE TABLE people (id int);\nCREATE FUNCTION cleanup() RETURNS int RETURN 1;\n',
      '2.sql': 'CREATE TABLE orders (p int REFERENCES people(id), q int REFERENCES invoices(id));\n',
      'app.js': 'function invoices() {}\nfunction run() { cleanup(); }\n',
    });
    expect(callers(g, g.getNodesByName('people')[0]!.id)).toEqual(['orders']);
    expect(callers(g, g.getNodesByName('invoices')[0]!.id)).toEqual([]);
    expect(callers(g, g.getNodesByName('cleanup')[0]!.id)).toEqual([]);
  });
});

it('tracks stylesheets so the names in them can be searched, without minified copies', async () => {
  const g = await index({ 'a.css': '.shop-card { color: var(--shop-brand); }', 'b.scss': '.b {}', 'a.min.css': '.shop-card{}', 'x.js': 'f();' });
  expect(g.getFiles().map((f) => f.path).sort()).toEqual(['a.css', 'b.scss', 'x.js']);
});
