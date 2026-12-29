import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { GraphCall } from '../src';

/** A throwaway project, and the edges one synthesizer added to it as `source -> target`. */
export function wordpressFixture() {
  let dir = '';
  return {
    setup: () => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-')); },
    teardown: () => { fs.rmSync(dir, { recursive: true, force: true }); },
    dir: () => dir,
    write(rel: string, body: string) {
      const p = path.join(dir, rel);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, body);
    },
    async edges(synthesizedBy: string): Promise<string[]> {
      const indexed = GraphCall.isInitialized(dir);
      const cg = indexed ? await GraphCall.open(dir) : await GraphCall.init(dir, { silent: true });
      if (!indexed) await cg.indexAll();
      const rows = (cg as any).db.db
        .prepare(
          `SELECT s.qualified_name s, s.name sn, s.kind sk, t.qualified_name t, t.name tn, t.kind tk
           FROM edges e JOIN nodes s ON s.id = e.source JOIN nodes t ON t.id = e.target
           WHERE json_extract(e.metadata, '$.synthesizedBy') = ?`,
        )
        .all(synthesizedBy) as Record<string, string>[];
      cg.close?.();
      const label = (kind: string, name: string, qualified: string) => (kind === 'method' ? qualified : name);
      return rows.map((r) => `${label(r.sk!, r.sn!, r.s!)} -> ${label(r.tk!, r.tn!, r.t!)}`).sort();
    },
  };
}
