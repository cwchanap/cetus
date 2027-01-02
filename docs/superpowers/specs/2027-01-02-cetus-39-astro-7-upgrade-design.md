# CETUS-39: Upgrade Astro 5 to 7 with the Vercel adapter

**Ticket:** [CETUS-39](https://app.plane.so/cwchanap/browse/CETUS-39/) (moved from Linear HPA-1268) · [Implementation plan](../plans/2027-01-02-cetus-39-astro-7-upgrade-plan.md)

**Decision for review.** Go straight from Astro 5 to 7 in one PR. Move Astro, its React integration, the Vercel adapter and Vite together, and add two config settings that keep the pages looking as they do today. No page, island, game or API code changes.

## Why

The adapter and Astro majors are locked together. [#116](https://github.com/cwchanap/cetus/pull/116) bumped only the adapter to 11 and failed in CI and on Vercel, because that adapter needs an entrypoint Astro 5 does not have. Production is not affected. The cost of waiting is that adapter, Astro and Vite fixes no longer reach this repo.

## Goal and scope

Web runs on Astro 7 with the same pages, auth and score behavior as `main`, and a working Vercel preview.

| Package (in `apps/web`) | Now (locked) | Target |
| --- | --- | --- |
| `astro` | 5.13.5 | ^7.5.8 |
| `@astrojs/vercel` | 8.2.11 | ^12.0.3 |
| `@astrojs/react` | 4.4.2 | ^7.1.13 |
| `vite` (new direct dev dependency) | 6.3.5, 6.4.5 and 7.1.3 side by side | ^8.4.6, one copy |

**Not in scope**

- Expo SDK, `expo-audio` and `expo-status-bar` ([#115](https://github.com/cwchanap/cetus/pull/115), [#117](https://github.com/cwchanap/cetus/pull/117)). They need their own SDK upgrade.
- The open Dependabot PRs, and the Astro ESLint and Prettier plugin majors. The current versions still pass.
- New Astro 6 and 7 features: route caching, advanced routing, CSP, `astro:env`.
- Hardening, and compatibility with Astro 5 or 6.
- Test files under `src/pages/api` being published as routes, such as `/api/scores.test`. This happens on `main` today and the upgrade does not change it. It deserves its own small ticket.

## What a trial upgrade showed

The upgrade was tried on a scratch copy of `main` at `20d0510`. Nothing from it is committed. With the version bumps alone, build, typecheck and all 5,071 unit tests passed. Comparing the production output with today's showed changes that those checks do not catch.

| What changes | Effect here | Decision |
| --- | --- | --- |
| Astro 7 strips whitespace between inline elements | "Don't have an account?Create one", "Already have an account?Continue", "20270 activities" on Profile, "←Games" in the phone game bar | Set `compressHTML: true`, the previous default |
| Vite 8 minifies CSS for the newest browsers only | `-webkit-backdrop-filter` is dropped, so older Safari loses the blur behind glass panels and sheets | Set `vite.build.cssTarget` to the list in the Astro 7 guide: `['chrome111', 'edge111', 'firefox114', 'safari16.4', 'ios16.4']` |
| `astro dev` moves itself to the background when a coding agent runs it | Playwright reports "webServer exited early" and no E2E test runs. Agent runs of `bun run dev` are affected too | Add `--ignore-lock` to the `dev` and `web:dev` scripts, which keeps the server in the foreground and the two scripts identical |
| Bumping Astro without Vite leaves Vite 7 at the root | Unit tests run on Vite 7 while the app builds on Vite 8 | Declare `vite` directly and bump all four in one install |
| `getContainerRenderer` moved | Deprecated import in one test helper | Import from `@astrojs/react/container-renderer` |
| Vite 8 compiles JSX with Oxc | The `esbuild` block in `vitest.config.ts` is ignored with a warning | Delete the block |

With those decisions applied, production builds of both versions were rendered side by side: 32 pages at 1280×800 and 390×844, including the signed-in ones. Page text matched apart from random boards and countdowns. Lint, typecheck and all unit tests passed, and the iOS and Android export completed. A subset of the E2E suite (auth, home, settings, rewards, profile, leaderboard, score submission) gave 35 passed and 3 skipped. The full E2E suite and a real Vercel preview have **not** been run on Astro 7.

## Architecture

Nothing moves between packages. The change stays at the edge of `apps/web`: its manifest, Astro config, Vitest config, one test helper and the lockfile.

- **Config over markup.** `compressHTML: true` is one supported line that covers the whole site. Adding `{" "}` to each template would fix the four places found, and leave the next one to be found by eye.
- **Small guards in existing tests.** A config test pins both settings. The existing auth and Profile E2E specs and the `GameBar` unit test check the text itself. No new E2E spec file.
- **`preview` script unchanged.** Astro 7 also sends `astro preview` to the background, but the Vercel adapter does not support that command at all, so a flag would not make it work. Production output is checked on the Vercel preview instead, and the README and `CLAUDE.md` will say so.
- **Middleware stays.** The app keeps its own origin check with `security.checkOrigin: false`, so Apple's cross-site callback still works. In the trial, a cross-site form post was still refused with 403 and the Apple callback still passed.
- **Environment variables behave as before.** Astro 6 always inlines `import.meta.env` at build time. The auth and database values are already inlined today, so there is nothing to migrate. Changing a secret on Vercel still needs a redeploy.
- **Node.** Astro 7 needs Node 22.23.4 or newer. The Vercel project is on 22.x and the GitHub runner has Node 24, so no pin is added. Astro refuses to build on an older Node, and the adapter turns the build's major version into the function runtime (22.x here). Local machines need a recent Node 22 or 24.
- **Mobile.** The lockfile changes no Expo, React Native, React, Metro or NativeWind version. Keep the root `lightningcss` 1.30.1 override: NativeWind needs it, and Vite 8 builds correctly with it although it asks for 1.33.
- **Dependabot.** Keep the rule that ignores `@astrojs/vercel` majors, and add `astro`, `@astrojs/react` and `vite` to it. The four must keep moving together, or the next Vite major brings back the split this PR removes.

## Risks

- **Vercel preview.** This is the part the trial could not cover. The plan checks the preview of the final commit: fixed expected responses for auth, and screenshots against the `main` deployment.
- **Rollback.** Revert the one PR. There are no data or schema changes.

## References

[Upgrade to Astro 6](https://docs.astro.build/en/guides/upgrade-to/v6/) · [Upgrade to Astro 7](https://docs.astro.build/en/guides/upgrade-to/v7/) · [Vite 8 migration](https://vite.dev/guide/migration)
