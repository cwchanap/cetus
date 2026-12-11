// @vitest-environment node
import { describe, it, expect } from 'vitest'
import config from '../../playwright.config'

// Guards the local-E2E failure mode where a server already listening on :4325
// made Playwright skip the webServer command entirely — e2e:db:init never ran
// and E2E_FILE_DB was unset, so the suite silently hit a dev server backed by
// the real Turso DB.
describe('playwright webServer config', () => {
    const webServer = Array.isArray(config.webServer)
        ? config.webServer[0]
        : config.webServer

    it('never reuses an existing server on the E2E port', () => {
        expect(webServer?.reuseExistingServer).toBe(false)
    })

    it('initializes the schema and boots with the dedicated E2E database', () => {
        // R39: the init script and the dev server MUST agree on the
        // dedicated E2E file db/e2e.sqlite — both run under E2E_FILE_DB=1,
        // init first (fresh-DB delete + schema) before the server boots.
        expect(
            webServer?.command?.startsWith('E2E_FILE_DB=1 bun run e2e:db:init')
        ).toBe(true)
        expect(webServer?.command).toContain('E2E_FILE_DB=1 bun run web:dev')
        expect(webServer?.url).toBe('http://localhost:4325')
        expect(config.use?.baseURL).toBe(webServer?.url)
    })
})
