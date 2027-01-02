# CETUS-39: Astro 7 upgrade implementation plan

**Ticket:** [CETUS-39](https://app.plane.so/cwchanap/browse/CETUS-39/) · [Design spec](../specs/2027-01-02-cetus-39-astro-7-upgrade-design.md)

**Goal:** Web runs on Astro 7, the matching Vercel adapter and one copy of Vite 8, and looks and behaves as it does on `main`. One PR; the steps below are commits. Paths are relative to `apps/web` unless they start at the repository root.

## 1. Record the baseline

- [ ] Start from current `main`. Install with Bun 1.3.14 and `--frozen-lockfile`.
- [ ] Note the unit, E2E and mobile export results on `main`, so an existing failure is not blamed on the upgrade.

## 2. Move the versions and config together (one working commit)

- [ ] `package.json`: set the four versions from the spec, including `vite` as a direct dev dependency. Add `--ignore-lock` to `dev` and `web:dev`. Run one install from `main`'s lockfile.
- [ ] `astro.config.mjs`: add `compressHTML: true` and `vite.build.cssTarget: ['chrome111', 'edge111', 'firefox114', 'safari16.4', 'ios16.4']`. Remove the Tailwind plugin type cast, which a single Vite makes unnecessary.
- [ ] `vitest.config.ts`: delete the ignored `esbuild` block.
- [ ] `src/test/createContainer.ts`: use the new `container-renderer` import.
- [ ] Before committing, check that `bun.lock` holds exactly one `vite`, and that no Expo, React Native, React, Metro or NativeWind version changed. If either fails, restore the lockfile and install again. Do not edit it by hand.
- [ ] Before committing, run typecheck, unit tests and build. `dist/client` is still filled (CI uploads `apps/web/dist/`), and the built CSS contains `-webkit-backdrop-filter`.

## 3. Guard the two output settings in existing tests

- [ ] `e2e/auth/authentication.spec.ts`: assert the full sentences "Don't have an account? Create one with Google" and "Already have an account? Continue with Google".
- [ ] `src/components/ui/GameBar.test.ts`: assert the space between the arrow and the label.
- [ ] Add a small config test in `src/test`, next to `playwright-config.test.ts`, that pins `compressHTML` and the Safari and iOS entries of `cssTarget`.
- [ ] `e2e/pages/profile-activity.spec.ts`, first test: sign in with `signInTestUser(page)` before opening `/profile`, and fail on a redirect to login instead of skipping. Assert that the activity heading contains `<year> 0 activities` for the new user.
- [ ] Prove each guard once: it fails with the setting removed and passes with it restored. Clear the Vite cache in `node_modules` between the two runs, because the trial saw stale compiled templates after a config change.

## 4. Update the repository notes

- [ ] Correct the Astro version in `CLAUDE.md` and `README.md`, and state the minimum Node version in the README quick start.
- [ ] In the same two files, replace the `bun run preview` instruction: production output is checked on the commit's Vercel preview, because the Vercel adapter does not support `astro preview`.
- [ ] `.github/dependabot.yml`: ignore majors for `astro`, `@astrojs/react`, `@astrojs/vercel` and `vite`, and name all four in the comment.

## E2E acceptance criteria

An agent runs every check on the final commit of the PR and records the results in the PR description. Web only: no native run is needed, because no mobile code changes.

**Commands**

- [ ] These pass from a clean checkout: `bun install --frozen-lockfile`, `bun run lint`, `bun run format:check`, `bun run turbo run typecheck`, `bun scripts/check-vitest-discovery.ts`, `bun run test:run`, `bun run build`.
- [ ] The unit test count is not lower than on `main`.
- [ ] The full Playwright suite passes with `bun run test:e2e`, including signed-in score submission.
- [ ] Mobile Jest passes, and `expo export --platform all` completes for iOS and Android.
- [ ] GitHub Actions is green on the final commit. Most CI jobs skip draft PRs, so this runs once the PR is marked ready and must pass before merge. If the E2E workflow no longer runs on PRs by then ([#148](https://github.com/cwchanap/cetus/pull/148)), start it on the branch by hand.

**Vercel preview (Vercel MCP and a browser MCP)**

- [ ] The preview for the final commit is `READY`. Astro stops the build on a Node older than 22.23.4, so this also proves the build's Node version.
- [ ] The function runtime is a supported Node (22.x today), and the build log has no adapter warning about an unsupported Node version.
- [ ] `/`, `/login`, `/leaderboard` and all 23 game routes return 200. `/settings` redirects to `/login?redirect=/settings`.
- [ ] Game smoke: Snake (canvas), Mine Grid (DOM) and Tetris (controller-owned board) each start from the Start sheet, accept input and reach the Results sheet with no console errors.
- [ ] Auth smoke. Send each request once, without following redirects, and check the first response:
  - `GET /api/auth/get-session` as a guest returns 200 with no session.
  - The login page's Google request (`POST /api/auth/sign-in/social`, JSON body with `provider: google`) returns 200 and a `https://accounts.google.com/` URL. Its `redirect_uri` is the deployment's auth origin (`BETTER_AUTH_URL` if set, otherwise the preview's own origin) plus `/api/auth/callback/google`, and its `state` and `code_challenge` are not empty.
  - A form post to `/api/user/profile` from another origin returns the middleware's 403.
  - A form post to `/api/auth/callback/apple` with origin `https://appleid.apple.com` returns a 302 to the same path, with the posted `code` and `state` in the query.
  - Real provider sign-in is not automated. The signed-in flows are covered by the Playwright suite.
- [ ] Runtime logs for the preview show no errors during these checks.

**Visual parity (no mock-up on the ticket, so the `main` deployment is the reference)**

- [ ] Compare `/`, `/login` and `/snake` with its Start sheet open, at 1280×800 and 390×844. Text spacing, game bar, layout, colors and backdrop blur match. Animation frames may differ.
