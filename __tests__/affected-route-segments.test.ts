/** A URL segment called `test` in a route file's path does not make it a test. */
import { describe, it, expect } from 'vitest';
import { isSuiteFile } from '../src/search/query-utils';

describe('which affected files are tests', () => {
  it.each([
    'app/api/flows/[id]/test/route.ts',
    'src/app/test/page.tsx',
    'src/routes/test/+page.server.ts',
    'src/pages/api/hooks/test/index.ts',
    'server/api/test/index.get.ts',
  ])('%s is a route', (file) => {
    expect(isSuiteFile(file)).toBe(false);
  });

  it.each([
    'app/api/flows/[id]/test/route.test.ts',
    'app/__tests__/route.ts',
    'src/pages/api/hooks.spec.ts',
    'test/app/page.tsx',
    'tests/routes/users.ts',
    'src/test/java/UserTest.java',
    'pkg/test_calc.py',
  ])('%s is a test', (file) => {
    expect(isSuiteFile(file)).toBe(true);
  });
});
