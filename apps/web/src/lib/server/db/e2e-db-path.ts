import path from 'node:path'

/**
 * The E2E database file (HPA-1293 final review R39): E2E runs own
 * `db/e2e.sqlite` and never touch the local dev database `db/db.sqlite`.
 * One resolver shared by the runtime client (`client.ts`), the schema
 * initializer (`scripts/init-e2e-db.ts`) and the Playwright auth helper
 * (`e2e/helpers/test-auth.ts`) so all three can never disagree.
 */
export function resolveE2eDbPath(fromDir: string = process.cwd()): string {
    return path.resolve(fromDir, 'db', 'e2e.sqlite')
}
