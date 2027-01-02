# CETUS-39: Astro 7 upgrade implementation plan

**Ticket:** [CETUS-39](https://app.plane.so/cwchanap/browse/CETUS-39/) · [Design spec](../specs/2027-01-02-cetus-39-astro-7-upgrade-design.md)

**Goal:** Web runs on Astro 7, the matching Vercel adapter and one copy of Vite 8, and looks and behaves as it does on `main`. One PR; the steps below are commits. Paths are relative to `apps/web` unless they start at the repository root.

## 1. Record the baseline

- [ ] Start from current `main`. Install with Bun 1.3.14 and `--frozen-lockfile`.
- [ ] Note the unit, E2E and mobile export results on `main`, so an existing failure is not blamed on the upgrade.
- [ ] Take screenshots of the latest `main` deployment for the visual check below.

## 2. Move the versions together

- [ ] In `package.json`, set the four versions from the spec, including `vite` as a direct dev dependency. Run one install from `main`'s lockfile.
- [ ] Check that `bun.lock` holds exactly one `vite`, and that no Expo, React Native, React, Metro or NativeWind version changed. If either fails, restore the lockfile and install again. Do not edit it by hand.

## 3. Keep the output and tooling the same

- [ ] `astro.config.mjs`: add `compressHTML: true` and `vite.build.cssTarget`. Remove the Tailwind plugin type cast, which a single Vite makes unnecessary.
- [ ] `package.json`: add `--ignore-lock` to `web:dev`.
- [ ] `vitest.config.ts`: delete the ignored `esbuild` block.
- [ ] `src/test/createContainer.ts`: use the new `container-renderer` import.
- [ ] Add one small E2E check that the login, signup and phone game bar text keeps its spaces ("account? Create", "account? Continue", "← Games").

## 4. Update the repository notes

- [ ] Correct the Astro version in `CLAUDE.md` and `README.md`, and state the minimum Node version in the README.
- [ ] `.github/dependabot.yml`: ignore majors for `astro`, `@astrojs/react` and `@astrojs/vercel`, and update the comment.

## E2E acceptance criteria

An agent runs every check on the final commit of the PR and records the results in the PR description. Web only: no native run is needed, because no mobile code changes.

**Commands**

- [ ] These pass from a clean checkout: `bun install --frozen-lockfile`, `bun run lint`, `bun run format:check`, `bun run turbo run typecheck`, `bun scripts/check-vitest-discovery.ts`, `bun run test:run`, `bun run build`.
- [ ] The unit test count is not lower than on `main`.
- [ ] The full Playwright suite passes with `bun run test:e2e`, including signed-in score submission. CI skips draft PRs, so run it in the agent session or start the E2E workflow on the branch by hand.
- [ ] Mobile Jest passes, and `expo export --platform all` completes for iOS and Android.

**Vercel preview (Vercel MCP and a browser MCP)**

- [ ] The preview for the final commit is `READY`, with no errors in its build log.
- [ ] `/`, `/login`, `/leaderboard` and all 23 game routes return 200. `/settings` redirects to `/login?redirect=/settings`.
- [ ] Game smoke: Snake (canvas), Mine Grid (DOM) and Tetris (controller-owned board) each start from the Start sheet, accept input and reach the Results sheet with no console errors.
- [ ] Auth smoke: `/api/auth/get-session`, a Google sign-in request, a cross-site form post to `/api/user/profile` and a post to the Apple callback give the same status and redirect target as the current `main` deployment. Real provider sign-in is not automated; the signed-in flows are covered by the Playwright suite.
- [ ] Runtime logs for the preview show no errors during these checks.

**Visual parity (no mock-up on the ticket, so `main` is the reference)**

- [ ] Compare screenshots of the preview and the `main` deployment at 1280×800 and 390×844 for home, login, signup, leaderboard, Snake, Mine Grid, Tetris and an open Start sheet. Layout, fonts, colors, spacing and backdrop blur match. Random boards, countdowns and animation frames may differ.
- [ ] Take the same pair from local runs of `main` and the branch for the signed-in pages: dashboard, profile, settings, challenges and achievements.
- [ ] The built CSS still contains `-webkit-backdrop-filter`.
