/**
 * Database schemas: what a Prisma model or a SQL table names, and a Prisma
 * client call (`prisma.user.create()`) → `model User`.
 */
import type { FrameworkResolver } from '../types';

const PRISMA_CALL = /(?:^|[.\]])(\w+)\.(?:find(?:Unique|First)(?:OrThrow)?|findMany|create(?:Many(?:AndReturn)?)?|update(?:Many(?:AndReturn)?)?|upsert|delete(?:Many)?|count|aggregate|groupBy)$/;
const SCRIPTS = ['typescript', 'javascript', 'tsx', 'jsx'] as const;

export const schemaResolver: FrameworkResolver = {
  name: 'schema',
  languages: ['prisma', 'sql'],
  resolveLanguages: ['prisma', 'sql', ...SCRIPTS],

  detect: (context) => context.getAllFiles().some((f) => /\.(?:prisma|sql)$/i.test(f)),

  claimsReference: (name) => PRISMA_CALL.test(name),

  // A table's foreign key names a table, never a function that shares its name.
  ownsReference: (ref) => ref.language === 'prisma' || ref.language === 'sql',

  resolve(ref, context) {
    const schema = ref.language === 'prisma' || ref.language === 'sql';
    const accessor = schema ? null : PRISMA_CALL.exec(ref.referenceName)?.[1];
    if (!schema && !accessor) return null;
    const name = accessor ? accessor[0]!.toUpperCase() + accessor.slice(1) : ref.referenceName;
    const language = schema ? ref.language : 'prisma';
    const found = context.getNodesByName(name).filter((n) => n.language === language && n.kind !== 'file');
    // A table made again by a later migration: the first is where it is defined.
    const target = found.find((n) => n.filePath === ref.filePath) ?? (language === 'sql' || found.length === 1 ? found[0] : undefined);
    return target ? { original: ref, targetNodeId: target.id, confidence: 0.95, resolvedBy: 'framework' } : null;
  },
};
