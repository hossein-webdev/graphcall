/** PHP written without its `<?php` tag is still read; a page of markup is not turned into code. */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { GraphCall } from '../src';
import { wordpressFixture } from './wordpress-fixture';

describe('PHP without an open tag', () => {
  const fx = wordpressFixture();
  beforeEach(fx.setup);
  afterEach(fx.teardown);

  it('reads the code, at its own lines, and leaves markup alone', async () => {
    fx.write('lib.php', `// helpers
/* kept for the old theme */

function acme_first() { return acme_second(); }
function acme_second() { return $GLOBALS['x']{0}; }
`);
    fx.write('view.php', '<!-- function acme_markup() {} -->\n<script>\nfunction acme_script(a) { return a; }\n</script>\n');
    fx.write('notes.php', '// see below\n<div>function acme_prose() {}</div>\n');
    const cg = await GraphCall.init(fx.dir(), { silent: true });
    await cg.indexAll();
    const functions = cg.getNodesByKind('function').map((n) => `${n.filePath}:${n.startLine} ${n.name}`).sort();
    expect(functions).toEqual(['lib.php:4 acme_first', 'lib.php:5 acme_second']);
    const [first] = cg.getNodesByName('acme_first');
    expect(cg.getCallees(first!.id).map((c) => c.node.name)).toEqual(['acme_second']);
    cg.close();
  });
});
