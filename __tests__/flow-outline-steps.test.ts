/**
 * The outline lists every step of a handler before it opens any of them, in the
 * order they run, with the database reads and writes among them.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { GraphCall } from '../src';
import { buildFlowOutline, flowEntry } from '../src/graph/flow-outline';

const HELPERS = ['checkRate', 'readBody', 'measure', 'findShop', 'buildFeed', 'signFeed', 'countRows', 'trimRows', 'storeFeed'];
const FILES: Record<string, string> = {
  'package.json': '{"name":"demo","dependencies":{"express":"^4","next":"^15","@prisma/client":"^5"}}',
  'prisma/schema.prisma': 'model Shop {\n  id Int @id\n}\n\nmodel AuditLog {\n  id Int @id\n}\n',
  'src/db.ts': "import { PrismaClient } from '@prisma/client';\nexport const prisma = new PrismaClient();\n",
  'src/helpers.ts': `import { prisma } from './db';
export function hashToken(t: string) { return t; }
export function sameToken(a: string, b: string) { return a === b; }
export function fail(status: number) { return status; }
export function log(m: string) { return m; }
${HELPERS.map((name) => `export function ${name}(x: unknown) { log('${name}'); return inner_${name}(x); }\nfunction inner_${name}(x: unknown) { log('in'); return x; }`).join('\n')}
export async function writeAudit(note: string) { await prisma.auditLog.create({ data: { note } }); }
`,
  'app/shops/[id]/feed/route.ts': `import { prisma } from '../../../../src/db';
import { hashToken, sameToken, fail, ${HELPERS.join(', ')}, writeAudit } from '../../../../src/helpers';
export async function POST(req: Request) {
  if (!checkRate(req)) return fail(429);
  const token = req.headers.get('x-token');
  if (!sameToken(token, hashToken('a'))) return fail(403);
  const body = readBody(req);
  measure(body);
  const shop = await prisma.shop.findUnique({ where: { id: 1 } });
  if (!findShop(shop)) return fail(404);
  const feed = signFeed(buildFeed(body));
  countRows(feed);
  trimRows(feed);
  storeFeed(feed);
  await prisma.shop.update({ where: { id: 1 }, data: {} });
  await writeAudit('stored');
  return Response.json(feed);
}
`,
  'src/server.ts': `import express from 'express';
import { hashToken, sameToken, fail, readBody, writeAudit } from './helpers';
const app = express();
app.post('/login', async (req, res) => {
  const body = readBody(req.body);
  try {
    if (sameToken(hashToken(body), 'a')) {
      await writeAudit('login');
    }
  } catch (err) {
    fail(500);
  }
});
`,
};

describe('flow outline steps', () => {
  let dir: string;
  let cg: GraphCall;
  const outline = async (query: string, lines?: number): Promise<string> => {
    const entry = flowEntry(cg, query);
    expect(entry, query).not.toBeNull();
    return buildFlowOutline(cg, entry!, lines);
  };
  /** The parts found, in the order the text has them. */
  const inText = (text: string, parts: string[]): string[] => {
    const missing = parts.filter((p) => !text.includes(p));
    expect(missing, text).toEqual([]);
    return [...parts].sort((a, b) => text.indexOf(a) - text.indexOf(b));
  };

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'graphcall-flow-steps-'));
    for (const [rel, text] of Object.entries(FILES)) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), text);
    }
    cg = GraphCall.initSync(dir);
    await cg.indexAll();
  }, 120_000);

  afterAll(() => {
    cg?.destroy();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('keeps the last step of a long handler, whatever has to be left closed', async () => {
    const steps = ['- checkRate', '- hashToken', '- sameToken', '- readBody', '- measure', '- reads table Shop', '- findShop',
      '- buildFeed', '- signFeed', '- countRows', '- trimRows', '- storeFeed', '- writes table Shop', '- writeAudit'];
    for (const lines of [60, 20]) {
      const text = await outline('POST /shops/:id/feed', lines);
      expect(inText(text, steps), text).toEqual(steps);
      expect(text.split('\n').length).toBeLessThan(lines + 8);
    }
    const short = await outline('POST /shops/:id/feed', 20);
    expect(short).toContain('steps inside)');
    expect(short).toContain('Not every step is opened');
  });

  it('counts the calls of a helper on many exits, with the condition of each', async () => {
    const line = (await outline('POST /shops/:id/feed')).split('\n').find((l) => l.includes('- fail'))!;
    expect(line).toContain('fail (3 calls)');
    expect(line.match(/only if|or if/g)).toEqual(['only if', 'or if', 'or if']);
  });

  it('prints a long condition once, and a logger every step calls on one line', async () => {
    const text = await outline('POST /shops/:id/feed');
    expect(text).toContain('(same condition)');
    expect(text).toContain('also log');
  });

  it('places the calls of a handler written inside the route', async () => {
    const text = await outline('POST /login');
    const steps = ['- readBody', '- hashToken', '- sameToken', '- writeAudit', '- fail'];
    expect(inText(text, steps), text).toEqual(steps);
    expect(text.split('\n').find((l) => l.includes('- writeAudit'))).toContain('only if sameToken(');
    const at = cg.getOutgoingEdges(flowEntry(cg, 'POST /login')!.id).filter((e) => e.kind === 'calls').map((e) => e.line);
    expect(new Set(at).size).toBeGreaterThan(3);
  });

  it('takes a route in the way its framework writes it', () => {
    const route = flowEntry(cg, 'POST /shops/:id/feed')!.id;
    for (const query of ['/shops/[id]/feed', 'POST /shops/{id}/feed', '/shops/<int:id>/feed', '/shops/[...id]/feed']) {
      expect(flowEntry(cg, query)?.id, query).toBe(route);
    }
  });
});
