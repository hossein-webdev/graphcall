/** Template loaders with a literal name reach the template file. */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { wordpressFixture } from './wordpress-fixture';

describe('WordPress template edges', () => {
  const fx = wordpressFixture();
  beforeEach(fx.setup);
  afterEach(fx.teardown);

  it('finds the file WordPress would load, and nothing for a built name', async () => {
    for (const rel of ['parts/card.php', 'parts/card-small.php', 'parts/row.php', 'sidebar-demo.php', 'templates/cart/mini.php']) {
      fx.write(`demo/${rel}`, '<?php\necho 1;\n');
    }
    fx.write('demo/inc/render.php', `<?php
function demo_small() { get_template_part('parts/card', 'small'); }
function demo_fallback() { get_template_part('parts/row', 'missing'); }
function demo_located() { locate_template(array('sidebar-demo.php'), true); }
function demo_woo() { wc_get_template('cart/mini.php', array()); }
function demo_dynamic($n) { get_template_part('parts/card', $n); get_template_part("parts/$n"); }
`);
    expect(await fx.edges('wp-template')).toEqual([
      'demo_fallback -> row.php',
      'demo_located -> sidebar-demo.php',
      'demo_small -> card-small.php',
      'demo_woo -> mini.php',
    ]);
  });
});
