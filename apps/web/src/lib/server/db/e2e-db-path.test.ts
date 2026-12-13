import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { resolveE2eDbPath } from './e2e-db-path'

describe('resolveE2eDbPath', () => {
    it('resolves db/e2e.sqlite under an explicit root', () => {
        expect(resolveE2eDbPath('/tmp/cetus-app')).toBe(
            path.resolve('/tmp/cetus-app', 'db', 'e2e.sqlite')
        )
    })

    it('defaults to the process cwd', () => {
        expect(resolveE2eDbPath()).toBe(
            path.resolve(process.cwd(), 'db', 'e2e.sqlite')
        )
    })
})
