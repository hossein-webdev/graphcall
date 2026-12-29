/**
 * The references listed as possible callers of a definition are in its own
 * language: a Python `m.get(...)` is no candidate for a PHP `get`.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import GraphCall from '../src/index';
import { ToolHandler } from '../src/mcp/tools';
import { unresolvedWarning } from '../src/graph/unresolved-warning';

describe('possible callers stay in the definition\'s language', () => {
  let dir: string;
  let cg: GraphCall;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'graphcall-possible-'));
    const write = (name: string, content: string) => fs.writeFileSync(path.join(dir, name), content);
    write('store.php', "<?php\nclass Store {\n  public function get($key) {\n    return $key;\n  }\n}\n\nfunction read_setting($source) {\n  return $source->get('mode');\n}\n");
    write('lookup.py', 'def read_mode(settings):\n    return settings.get("mode")\n\ndef read_size(m):\n    return m.get("size")\n');
    cg = GraphCall.initSync(dir);
    await cg.indexAll();
  }, 120_000);

  afterAll(() => {
    cg?.destroy();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('lists no Python call for a PHP method', async () => {
    const result = await new ToolHandler(cg).execute('graphcall_explore', { query: 'get' });
    const text = result.content?.[0]?.text ?? '';
    expect(text).toContain('store.php:9');
    expect(text).not.toContain('lookup.py');
  });

  it('counts no Python call in the warning beside callers', () => {
    const php = cg.getNodesByName('get').filter((node) => node.language === 'php');
    expect(unresolvedWarning(cg, php)?.unresolvedReferences ?? 0).toBeLessThanOrEqual(1);
  });
});
