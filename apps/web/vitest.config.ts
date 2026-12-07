import { defineConfig } from 'vitest/config'
import { getViteConfig } from 'astro/config'
import { resolve } from 'path'

// `getViteConfig` returns an Astro `UserConfig` whose generated type omits the
// vitest `test` key. Narrow the escape to exactly that boundary: build a typed
// Vitest `UserConfig` (which DOES include `test`), and cast only the input to
// `getViteConfig` / its output back across the incompatibility boundary.
type VitestUserConfig = Parameters<typeof defineConfig>[0]

const appRoot = import.meta.dirname

const vitestConfig: VitestUserConfig = {
    // Pin Vite/Vitest's root so the `src/**` globs below resolve under
    // apps/web even when the root workspace config runs this project with
    // cwd = repo root. Astro's own config root is pinned separately in the
    // getViteConfig inlineConfig at the bottom of this file.
    root: appRoot,
    // Islands (.tsx) compile with the automatic JSX runtime in both the Astro
    // build and tests; without this, the classic transform needs a React
    // import in every test file.
    esbuild: {
        jsx: 'automatic',
    },
    test: {
        environment: 'jsdom',
        globals: true,
        setupFiles: ['./src/test/setup.ts'],
        include: [
            'src/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}',
            'src/test/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}',
        ],
        coverage: {
            provider: 'v8',
            exclude: [
                'e2e/**',
                'node_modules/**',
                '**/*.config.*',
                '**/types.ts',
                '**/index.ts',
                '**/*.astro',
            ],
        },
        env: {
            TURSO_DATABASE_URL: 'libsql://test-db.turso.io',
            TURSO_AUTH_TOKEN: 'test-token',
            BETTER_AUTH_SECRET: 'test-secret',
            BETTER_AUTH_URL: 'http://localhost:4321',
            GOOGLE_CLIENT_ID: 'test-google-client-id',
            GOOGLE_CLIENT_SECRET: 'test-google-secret',
        },
        server: {
            deps: {
                // createContainer loads @astrojs/react's server renderer via
                // loadRenderers; that module imports the astro:react:opts
                // virtual module. Left external (the node_modules default),
                // Node's ESM loader receives the astro: protocol and throws.
                // Inline these so Vite transforms them and the virtual-module
                // resolution applies.
                inline: [
                    /node_modules\/@astrojs\/react\//,
                    /node_modules\/astro\/dist\/virtual-modules\//,
                ],
            },
        },
    },
    resolve: {
        alias: {
            '@': resolve(appRoot, './src'),
        },
    },
}

export default defineConfig(
    getViteConfig(vitestConfig as Parameters<typeof getViteConfig>[0], {
        root: appRoot,
        vite: {
            // Tests use the explicit `test.env` values above. Do not load
            // apps/web/.env here: Astro exposes private env entries to
            // transformed server modules in dev mode.
            envDir: false,
        },
    }) as VitestUserConfig
)
