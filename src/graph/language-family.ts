/**
 * The languages whose code reaches each other by name, as resolution's name
 * matcher groups them (kept here so a read never loads it).
 */
const FAMILIES: readonly (readonly string[])[] = [
  ['typescript', 'javascript', 'tsx', 'jsx', 'arkts', 'svelte', 'vue', 'astro'],
  ['java', 'kotlin', 'scala'],
  ['c', 'cpp', 'objc', 'swift'],
  ['csharp', 'razor', 'vbnet'],
  ['cfml', 'cfscript'],
];

export function languageFamily(language: string): readonly string[] {
  return FAMILIES.find((family) => family.includes(language)) ?? [language];
}
