/**
 * client.ts resolves its file-DB fallback through resolveE2eDbPath:
 * with E2E_FILE_DB=1 the libsql client must be created against the
 * dedicated db/e2e.sqlite. The kysely/libsql surfaces are stubbed —
 * importing the real ones would run the client's top-level PRAGMA
 * against a live database.
 */
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveE2eDbPath } from './e2e-db-path'

const { createClientMock } = vi.hoisted(() => ({
    createClientMock: vi.fn((..._args: [{ url: string }]) => ({})),
}))

vi.mock('@libsql/kysely-libsql', () => ({
    LibsqlDialect: class {},
    libsql: { createClient: createClientMock },
}))

vi.mock('kysely', () => ({
    Kysely: class {},
    sql: () => ({ execute: async () => [] }),
}))

describe('db client file fallback', () => {
    afterEach(() => {
        delete process.env.E2E_FILE_DB
        vi.resetModules()
    })

    it('points libsql at db/e2e.sqlite when E2E_FILE_DB=1', async () => {
        process.env.E2E_FILE_DB = '1'
        vi.resetModules()
        await import('./client')

        expect(createClientMock).toHaveBeenCalledTimes(1)
        const arg = createClientMock.mock.calls[0]?.[0]
        expect(arg?.url).toBe(pathToFileURL(resolveE2eDbPath()).toString())
    })
})
