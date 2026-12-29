/** PHP methods called by a name finished at run time, or by the language, are not listed as unused. */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { GraphCall } from '../src';
import { buildDeadCodeReport } from '../src/graph/dead-code';
import { wordpressFixture } from './wordpress-fixture';

describe('PHP methods nothing names', () => {
  const fx = wordpressFixture();
  beforeEach(fx.setup);
  afterEach(fx.teardown);

  const unused = async (): Promise<string[]> => {
    const cg = await GraphCall.init(fx.dir(), { silent: true });
    await cg.indexAll();
    const report = buildDeadCodeReport(cg, { kinds: ['method'], includeExported: true, loadedFiles: new Set(cg.getFiles().map((f) => f.path)) });
    cg.close();
    return report.entries.map((e) => e.node.name).sort();
  };

  it('keeps the methods a dynamic call can reach, in the class and around it', async () => {
    fx.write('base.php', `<?php
class Acme_Base {
    public function run($name) { $this->{'do' . $name}(); return [$this, "on_{$name}"]; }
    public function on_save() {}
}
`);
    fx.write('child.php', `<?php
require_once __DIR__ . '/base.php';
class Acme_Child extends Acme_Base {
    public function doExport() {}
    public function acmeForgotten() {}
}
class Acme_Other {
    public function doNothing() {}
}
(new Acme_Child())->run('Export');
`);
    expect(await unused()).toEqual(['acmeForgotten', 'doNothing']);
  });

  it('does not list magic methods', async () => {
    fx.write('magic.php', `<?php
class Acme_Magic {
    public function __call($n, $a) {}
    public static function __callStatic($n, $a) {}
    public function __get($n) {}
    public function __invoke() {}
    public function acmeForgotten() {}
}
new Acme_Magic();
`);
    expect(await unused()).toEqual(['acmeForgotten']);
  });

  it('keeps what a callable on a variable, or a built function name, can reach', async () => {
    fx.write('tools.php', `<?php
class Acme_Tool {
    public static function acme_rate() {}
    public static function acmeForgotten() {}
}
function acme_step_one() {}
function acme_lost() {}
function acme_go($class, $n) { call_user_func(array($class, 'acme_rate')); call_user_func('acme_step_' . $n); }
new Acme_Tool();
acme_go('Acme_Tool', 'one');
`);
    const cg = await GraphCall.init(fx.dir(), { silent: true });
    await cg.indexAll();
    const report = buildDeadCodeReport(cg, { kinds: ['method', 'function'], includeExported: true, loadedFiles: new Set(['tools.php']) });
    cg.close();
    expect(report.entries.map((e) => e.node.name).sort()).toEqual(['acmeForgotten', 'acme_lost']);
  });
});
