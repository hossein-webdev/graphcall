import { describe, it, expect, beforeAll } from 'vitest';
import { extractFromSource } from '../src/extraction';
import { loadGrammarsForLanguages, initGrammars } from '../src/extraction/grammars';

describe('functions assigned to the browser global', () => {
  beforeAll(async () => {
    await initGrammars();
    await loadGrammarsForLanguages(['javascript']);
  });

  it('names them after the property, and no other receiver', () => {
    const { nodes } = extractFromSource('page.js', `
window.openCart = function () {};
globalThis.closeCart = () => {};
panel.hidden = function () {};
`);
    const names = nodes.filter((n) => n.kind === 'function').map((n) => n.name).sort();
    expect(names).toEqual(['closeCart', 'openCart']);
  });
});
