import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { GraphCall } from '../src';

let dir = '';
let cg: GraphCall | null = null;
afterEach(() => {
  cg?.close();
  cg = null;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('a PHP parameter typed with a leading backslash', () => {
  it('links the call to that class, not a namesake', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'php-fqn-'));
    const files: Record<string, string> = {
      'app/Services/FooService.php': '<?php\nnamespace App\\Services;\nclass FooService { public function load() {} }\n',
      'app/Other/FooService.php': '<?php\nnamespace App\\Other;\nclass FooService { public function load() {} }\n',
      'app/Http/C.php': '<?php\nnamespace App\\Http;\nclass C {\n  public function run(\\App\\Services\\FooService $foo) { $foo->load(); }\n  public function maybe(?\\App\\Services\\FooService $bar) { $bar->load(); }\n}\n',
    };
    for (const [rel, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), text);
    }
    cg = GraphCall.initSync(dir);
    await cg.indexAll();
    const callers = (file: string): string[] => {
      const load = cg!.getNodesByName('load').find((n) => n.filePath === file)!;
      return cg!.getCallers(load.id).map((c) => c.node.name).sort();
    };
    expect(callers('app/Services/FooService.php')).toEqual(['maybe', 'run']);
    expect(callers('app/Other/FooService.php')).toEqual([]);
  });
});
