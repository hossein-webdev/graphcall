import type GraphCall from '../index';
import type { Node } from '../types';
import { languageFamily } from './language-family';

/**
 * The warning a callers / impact answer carries when the index holds references
 * under the symbol's name that resolution gave up on (upstream #3867). They name
 * no definition, so this is one count for the name, not per definition.
 */
export function unresolvedWarning(cg: GraphCall, targets: Node[]) {
  const names = [...new Set(targets.map((node) => node.name))];
  // Only the definitions' own languages: a Python `m.get()` is no use of a PHP `get`.
  const count = names.reduce((sum, name) => sum + cg.getUnlinkedReferencesNamed(name, 0,
    [...new Set(targets.filter((node) => node.name === name).flatMap((node) => languageFamily(node.language)))]).total, 0);
  if (count === 0) return undefined;
  const noun = count === 1 ? 'reference' : 'references';
  return {
    unresolvedReferences: count,
    message: `This list may be incomplete: ${count} unresolved ${noun} to the name ${names.map((n) => `"${n}"`).join(', ')} could not be tied to a definition. Search the source to check.`,
  };
}
