/**
 * A query naming a type and its member, or a file and a symbol in it, is
 * answered with that code and what an edge connects to it, not with every file
 * that happens to hold the same word.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import GraphCall from '../src/index';
import { ToolHandler } from '../src/mcp/tools';

const FILES: Record<string, string> = {
  'src/link-service.ts': `export class AcmeLinkService {
  link(id: string): string {
    const verb = 'linked ';
    return verb + id;
  }

  unlink(id: string): string {
    const verb = 'unlinked ';
    return verb + id;
  }
}
`,
  'src/controller.ts': `import { AcmeLinkService } from './link-service';
export function removeLink(service: AcmeLinkService): string {
  return service.unlink('1');
}
`,
  'src/unrelated-unlink.ts': 'export function unlinkTempFiles(): void {}\nexport const unlinkNote = 1;\n',
  'tools/acme_tool.py': 'from tools.helpers import sweep\n\ndef main():\n    return sweep()\n',
  'tools/helpers.py': 'def sweep():\n    return 1\n',
  'other/report.py': 'def main():\n    return 2\n',
  'other/export.py': 'def main():\n    return 3\n',
};

describe('explore for a named target', () => {
  let dir: string;
  let cg: GraphCall;
  const explore = async (query: string) => {
    const result = await new ToolHandler(cg).execute('graphcall_explore', { query });
    expect(result.isError ?? false).toBe(false);
    return result.content?.[0]?.text ?? '';
  };

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'graphcall-named-target-'));
    for (const [rel, text] of Object.entries(FILES)) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), text);
    }
    cg = GraphCall.initSync(dir);
    await cg.indexAll();
  }, 120_000);

  afterAll(() => {
    cg?.destroy();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it.each(['AcmeLinkService unlink', 'unlink AcmeLinkService', 'who calls AcmeLinkService unlink'])(
    '%s gives the method and its caller only',
    async (query) => {
      const text = await explore(query);
      expect(text).toContain("const verb = 'unlinked ';");
      expect(text).toContain('removeLink');
      expect(text).toMatch(/Defined in: `[^`]+:\d+` `.*class AcmeLinkService/);
      expect(text).not.toContain('unlinkTempFiles');
      expect(text).not.toContain("const verb = 'linked ';");
    },
  );

  it.each(['acme_tool.py main', 'acme_tool main', 'tools/acme_tool.py main'])(
    '%s leaves out other files that only have a main',
    async (query) => {
      const text = await explore(query);
      expect(text).toContain('**`tools/acme_tool.py`**');
      expect(text).toContain('return sweep()');
      expect(text).not.toContain('other/report.py');
      expect(text).not.toContain('other/export.py');
    },
  );

  it('keeps the blast radius to the pinned file, whatever else the question names', async () => {
    const text = await explore('tools/helpers.py and how AcmeLinkService removes a link');
    const start = text.indexOf('**Blast radius');
    expect(start).toBeGreaterThan(-1);
    const section = text.slice(start, text.indexOf('**Source Code**'));
    const entries = section.split('\n').filter((line) => line.startsWith('- '));
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) expect(entry).toContain('(tools/helpers.py:');
  });
});
