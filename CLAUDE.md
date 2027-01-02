# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Cetus is a sci-fi-themed single-player gaming platform built with Astro and Tailwind CSS. The platform features 23 fully implemented interactive games: Tetris Challenge, Bubble Shooter, Memory Matrix, Quick Math, Word Scramble, Reflex Coin Collection, Sudoku, Bejeweled, Path Navigator, Evader, 2048, Snake, Circuit Hacker, Satellite Sync, Ice Slide, Mine Grid, Pattern Pulse, Gravity Flip, Potion Sorter, Signal Switch, Rhythm Reactor, Asteroid Drift, and Chromatic Tide. Features include user authentication, score tracking, comprehensive achievement system with 4 rarity tiers, and a modern neon-styled design with holographic effects and animated backgrounds.

## Development Commands

### Package Manager
This project uses **Bun** (`bun@1.3.14`) as the package manager.

### Repository Layout
Bun-workspaces monorepo with a single root `bun.lock` (`bunfig.toml` pins the hoisted linker):
- `apps/web` (`@cetus/web`) — the Astro app: all renderers, DOM pages, Astro, auth, DB and `e2e/`/`scripts/`/`db/` live here
- `apps/mobile` (`@cetus/mobile`) — the Expo Router iOS/Android shell: four tabs, the shared 23-game catalog, Google/Apple browser OAuth via the web app's Better Auth server (application code consumes `@cetus/shared`, `@cetus/games`, `@cetus/api-client` and `@cetus/app-core`; components come from `@cetus/ui` — Metro resolves its `react-native` export conditions to `*.native.tsx` variants; styling pulls `@cetus/tokens` and tooling extends `@cetus/config`; mobile Jest is separate from root Vitest)
- `packages/shared` (`@cetus/shared`) — portable domain: Zod request schemas, wire DTOs, score types, achievements, challenges, validations (no DOM, no server deps)
- `packages/games` (`@cetus/games`) — portable game rules for all 23 games (BaseGame framework, game logic; depends on `@cetus/shared`, no DOM)
- `packages/api-client` (`@cetus/api-client`) — typed fetch client for the app API (14 methods; depends on `@cetus/shared`)
- `packages/config` (`@cetus/config`) — shared tsconfig/eslint base configs
- `packages/tokens` (`@cetus/tokens`) — CSS-only semantic theme tokens
- Dependency direction: `web → api-client → shared`, `web → games → shared`, `web → app-core → shared`/`games` and `mobile → api-client`/`app-core`/`games`/`ui`/`tokens` → `shared`; packages never import from `apps/web` or each other sideways (enforced by root ESLint `no-restricted-imports` on `packages/**` and per-package no-DOM `typecheck`)
- Root `package.json` scripts proxy into the web workspace via `bun run --cwd apps/web ...`; root `lint` runs `eslint .` over the whole repo

### Core Commands
- `bun run dev` - Start both database and web server in parallel (Turbo orchestrates both)
- `bun run web:dev` - Start Astro dev server only (localhost:4325)
- `bun run mobile:dev` - Start Expo dev server (development builds only, no Expo Go; needs `EXPO_PUBLIC_API_BASE_URL` pointing at the fixed HTTPS backend origin — see README "Mobile App (Expo)")
- `bun run db:dev` - Start local Turso SQLite database server
- `bun run build` - Build for production
- Production preview - Check production output on the commit's Vercel preview (the Vercel adapter does not support `astro preview`)
- `bun run astro` - Run Astro CLI commands
- `bun run typecheck` - Typecheck the web app (astro check)
- `bun run turbo run typecheck` - Typecheck every workspace package (isolated no-DOM typechecks for `shared`/`games`/`api-client` + web)

### Local Development Setup
To run the application locally, both the database and web server are required:
```sh
bun run dev        # Runs database + web server in parallel (recommended)
# OR separately:
bun run db:dev     # Terminal 1: Start database (required for auth/scores)
bun run web:dev    # Terminal 2: Start web server on localhost:4325
```
The local database file is `apps/web/db/db.sqlite` (git-ignored) and is never touched by E2E. For E2E, `bun run e2e:db:init` (runs `apps/web/scripts/init-e2e-db.ts` from the web cwd) is the single canonical schema initializer — it wipes and recreates the dedicated `apps/web/db/e2e.sqlite` (Better Auth migrations + `scripts/init-db.sql` + platform column backfill), which the dev server (`E2E_FILE_DB=1`) and `e2e/helpers/test-auth.ts` both resolve — and the Playwright `webServer` command runs it automatically before the dev server.

### Environment Setup
Required environment variables in `apps/web/.env` (the app lives in `apps/web`, so `.env` moved there from the repo root — never create one at the root):
```
TURSO_DATABASE_URL=your_turso_database_url
TURSO_AUTH_TOKEN=your_turso_auth_token
BETTER_AUTH_SECRET=your_32_char_secret
BETTER_AUTH_URL=http://localhost:4325 # for development
GOOGLE_CLIENT_ID=your_google_client_id
GOOGLE_CLIENT_SECRET=your_google_client_secret
# Optional Sign in with Apple — set all four or none (web stays Google-only without them).
# These are backend-only secrets; never expose them via EXPO_PUBLIC_* in the mobile app.
APPLE_SERVICE_ID=your_apple_services_id
APPLE_TEAM_ID=your_apple_team_id
APPLE_KEY_ID=your_apple_key_id
APPLE_PRIVATE_KEY=your_apple_p8_private_key_contents
# Optional mobile auth backend — set only while the fixed HTTPS origin serves
# the Expo app. Enables the Better Auth expo plugin (authorization proxy +
# deep-link origins); leave unset on a production deployment serving web only.
ENABLE_EXPO_AUTH=1
```

Migrating from a pre-monorepo checkout? Move any existing root `.env` to `apps/web/.env` and `db/db.sqlite` to `apps/web/db/db.sqlite` — copies at the repo root are no longer read.

### Testing
- `bun run test` - Run tests in watch mode (Vitest)
- `bun run test:ui` - Run tests with Vitest UI (visual dashboard)
- `bun run test:run` - Run tests once (CI mode)
- `bun run test:coverage` - Run tests with coverage report
- `bun run test:watch` - Alias for `bun run test`
- `bun run test src/lib/services/scoreService.test.ts` - Run single test file

### End-to-End Testing
- `bun run test:e2e` - Run Playwright end-to-end tests
- `bun run test:e2e:ui` - Run Playwright tests with UI mode
- `bun run test:e2e:headed` - Run Playwright tests in headed mode
- `bun run test:e2e:debug` - Run Playwright tests in debug mode
- `bun run test:e2e:report` - Show Playwright test report

### Code Quality
- `bun run lint` - Lint codebase with ESLint
- `bun run lint:fix` - Auto-fix lint issues
- `bun run format` - Format code with Prettier
- `bun run format:check` - Check code formatting

## Architecture

### Tech Stack
- **Framework**: Astro 7.5.8 (server-side rendering) with TypeScript
- **Deployment**: Vercel adapter with server output
- **Styling**: Tailwind CSS 4.1.3 with extensive sci-fi theme system
- **Database**: LibSQL (Turso) with Kysely query builder
- **Authentication**: Better Auth with email/password and Google OAuth
- **Graphics**: PixiJS 8.10.2 for game rendering
- **Testing**: Vitest with jsdom environment and Testing Library
- **E2E Testing**: Playwright for end-to-end testing across browsers
- **Code Quality**: ESLint + Prettier with lint-staged and Husky
- **Environment**: dotenv for environment variable management

### Database Architecture
- **LibSQL/SQLite**: Primary database with Turso for production
- **Kysely**: Type-safe SQL query builder with schema validation
- **Better Auth**: Handles user authentication, sessions, and social providers
- **Game Scores**: User game history and statistics tracking
- **Type Safety**: Complete TypeScript interfaces for all database entities

Key database entities:
- `user`, `session`, `account`, `verification` (Better Auth tables)
- `game_scores` - Individual game score records
- `user_stats` - Aggregated user statistics and preferences
- `user_achievements` - User achievement tracking (achievement definitions stored in code)

### Project Structure
Bun-workspace monorepo. Paths below are relative to `apps/web/`:
```
apps/web/
├── src/
│   ├── components/ui/     # Navigation/Footer Astro + shell-tokens test (reusable UI moved to packages/ui)
│   ├── components/islands/ # React hydration islands (SettingsPreferences, AppNotifications, UserDropdown, games/*Screen, …)
│   ├── lib/
│   │   ├── auth.ts        # Better Auth configuration
│   │   ├── auth-client.ts # Client-side auth utilities
│   │   ├── score-client.ts # Score tracking utilities
│   │   ├── server/        # Server-side utilities
│   │   │   └── db/        # Database layer (Kysely + LibSQL)
│   │   │       ├── client.ts  # Database connection
│   │   │       ├── queries.ts # Typed query functions
│   │   │       └── types.ts   # Database schema types
│   │   ├── services/     # Business logic services
│   │   │   ├── achievementService.ts # Achievement checking and awarding
│   │   │   └── scoreService.ts # Centralized score management
│   │   └── games/        # Game-specific logic
│   │       ├── core/      # Unified game framework (BaseGame, BaseRenderer, etc.)
│   │       ├── renderers/ # Renderer factory and implementations
│   │       ├── tetris/    # Tetris game implementation
│   │       ├── bubble-shooter/ # Bubble shooter implementation
│   │       ├── memory-matrix/ # Memory Matrix implementation
│   │       ├── mine-grid/    # Mine Grid implementation
│   │       ├── quick-math/ # Quick Math implementation
│   │       ├── word-scramble/ # Word Scramble implementation
│   │       ├── reflex/    # Reflex game implementation
│   │       ├── sudoku/    # Sudoku puzzle implementation
│   │       ├── bejeweled/ # Bejeweled match-3 implementation
│   │       ├── path-navigator/ # Path Navigator implementation
│   │       ├── evader/    # Evader implementation
│   │       ├── 2048/      # 2048 sliding puzzle implementation
│   │       ├── snake/     # Snake classic implementation
│   │       ├── circuit-hacker/ # Circuit Hacker implementation
│   │       ├── satellite-sync/ # Satellite Sync implementation
│   │       ├── pattern-pulse/ # Pattern Pulse implementation
│   │       ├── potion-sorter/ # Potion Sorter implementation
│   │       ├── signal-switch/ # Signal Switch implementation
│   │       ├── rhythm-reactor/ # Rhythm Reactor implementation
│   │       ├── asteroid-drift/ # Asteroid Drift implementation
│   │       └── chromatic-tide/ # Chromatic Tide implementation
│   ├── pages/
│   │   ├── api/          # API routes (auth, scores)
│   │   ├── login/        # Authentication pages
│   │   ├── signup/
│   │   ├── profile/      # User profile and statistics
│   │   └── [game]/       # Game-specific pages
│   ├── layouts/          # Page layouts (main, app)
│   └── middleware.ts     # Auth middleware
├── e2e/                  # Playwright end-to-end specs
├── scripts/              # init-e2e-db.ts, init-db.sql, validate-ice-slide-expedition.ts
├── db/                   # Local SQLite database (db.sqlite, git-ignored)
packages/
├── ui/                   # @cetus/ui — reusable React UI components (Button, Card, Select, overlays, …)
├── shared/               # @cetus/shared — portable domain, Zod request schemas, wire DTOs
├── games/                # @cetus/games — portable game rules (all 23 games' logic)
├── app-core/             # @cetus/app-core — portable `useGameSession` hook + BaseGame/handle session adapters (HPA-393)
├── api-client/           # @cetus/api-client — typed client for the app API (14 methods)
├── config/               # @cetus/config — shared tsconfig/eslint bases
└── tokens/               # @cetus/tokens — CSS-only semantic theme tokens
```
Root-level: `turbo.json` (task orchestration), `bunfig.toml` (hoisted linker pin), `eslint.config.js` (root base), `.prettierrc`, `.husky`, `.github/`.

### Authentication System
- **Better Auth**: Production-ready auth with email/password + OAuth
- **Session Management**: 7-day sessions with 1-day update intervals
- **Social Providers**: Google OAuth configured
- **Middleware**: Route protection and session validation
- **Type Safety**: Full TypeScript integration with auth state

### Game Engine Architecture
Games are modular with consistent patterns following standard structure:
- **Types**: Game state, config, and entity definitions
- **Game Logic**: Core game mechanics and state management
- **Renderer**: PixiJS-based (canvas games) or DOM-based rendering with container management
- **Utils**: Shared utilities and helper functions
- **Init**: Game initialization and setup

Each game follows: `types.ts` → `game.ts` → `renderer.ts` → `utils.ts`

**Core Game Framework** (`src/lib/games/core/`):
- **BaseGame**: Abstract base class for game logic with state management, scoring, and event emission
- **BaseRenderer**: Abstract renderer class with lifecycle methods and container management
- **GameEventEmitter**: Type-safe event system for game events (start, pause, resume, end, score-update, etc.)
- **GameTimer**: Countdown timer with pause/resume support and time-based callbacks
- **ScoreManager**: Centralized score tracking with bonus/penalty calculations and multipliers
- **RendererFactory**: Factory pattern for creating PixiJS or DOM renderers with proper configuration
- **notificationForwarder**: Web-only helper that attaches exactly one `forwardBaseGameResults` 'end' listener per BaseGame screen (single toast owner)

**Renderer Architecture**:
- **DOM-based**: Memory Matrix uses direct DOM manipulation with card grid; Mine Grid uses direct DOM manipulation with a Minesweeper-style grid; Pattern Pulse uses direct DOM manipulation with a four-pad memory-sequence grid; Potion Sorter uses direct DOM manipulation with a wrapping tube grid; Chromatic Tide uses direct DOM manipulation with a flood-fill board
- **PixiJS Canvas**: Tetris, Reflex, Bejeweled, Path Navigator, Evader, Snake, Circuit Hacker, Satellite Sync, Signal Switch, Rhythm Reactor, and Asteroid Drift use canvas rendering
- **Text-based**: Quick Math doesn't require visual renderer

**Game-Specific Notes**:
- **Sudoku**: Uses `utils.ts` for validation logic and puzzle generation
- **Word Scramble**: Includes `words.ts` for word dictionary
- **Reflex/Memory Matrix**: Have dedicated test files for game logic
- **Mine Grid**: BaseGame + DOMRenderer Minesweeper-style grid with three timed difficulty presets
- **Quick Math**: Text-based game without canvas (also has FrameworkGame.ts implementing BaseGame pattern)
- **2048**: Tile-based sliding puzzle with merge mechanics
- **Snake**: Classic snake game with PixiJS canvas rendering
- **Bubble Shooter**: Includes `physics.ts` for collision and projectile calculations
- **Circuit Hacker**: PixiJS canvas game with circuit-building/interaction mechanics
- **Satellite Sync**: PixiJS canvas game with satellite synchronization mechanics
- **Pattern Pulse**: BaseGame + DOMRenderer four-pad memory-sequence game
- **Gravity Flip**: PixiJS canvas runner with a `window.gravityFlipGame` debug handle
- **Potion Sorter**: BaseGame + DOMRenderer liquid-sort puzzle with authored presets, undo, and dead-end detection; exposes a `window.potionSorterGame` debug handle
- **Signal Switch**: BaseGame + PixiJS canvas lane-gate reflex game — switch gates to match incoming drone signals before impact; exposes a `window.signalSwitchGame` debug handle
- **Rhythm Reactor**: BaseGame + PixiJS + authored visual chart + `window.rhythmReactorGame`
- **Asteroid Drift**: BaseGame + PixiJS canvas momentum survival game — thrust through asteroids, collect energy orbs, and survive a 90-second drift; exposes a `window.asteroidDriftGame` debug handle
- **Chromatic Tide**: BaseGame + DOMRenderer flood-fill strategy game; exposes a `window.chromaticTideGame` debug handle

**Critical Astro-TypeScript Integration Pattern**:
Since HPA-393, every game route is a thin Astro page hosting one named React island (`apps/web/src/components/islands/games/*Screen.tsx`, hydrated `client:load`) — `GamePage.astro` is REMOVED. Since HPA-1292, all 23 routes render the shared `StandardGameShell` chrome: the legacy `GameScreen` wrapper and the `@cetus/ui` game chrome components (`GameTitle`, `GameStats`, `GameControls`, `GameOverlay`, `GameBreadcrumb`) are retired and deleted. The shell's own stable ids are intentional: `start-btn` (Start sheet) and `final-score` (Results sheet) are rendered by the shared `StartSheet`/`ResultsSheet` in `apps/web/src/components/games/standard/GameSheets.tsx` on all 23 routes and are what E2E drives — Start, Help, Records, Pause and Results live in sheets selected via `dialog[data-game-sheet]` with `data-sheet` equal to `start`, `results`, `help`, `records`, or `pause`. The RETIRED ids are the legacy per-game overlay/sidebar ones (`game-over-overlay`, `#stop-btn`, `#current-*`, `#easy-btn`, …). The rule that still stands: the *dynamic* game-board DOM is owned by exactly one controller per screen and TypeScript never builds structure with innerHTML:
```typescript
// ✅ CORRECT - Query for existing Astro elements
private setupDOM(): void {
  // Astro provides: <div id="game-board" class="..."></div>
  this.boardElement = document.getElementById('game-board') // Query existing
  // Only add/remove children, never overwrite parent HTML
}

private renderBoard(): void {
  if (!this.boardElement) return
  // Clear children safely
  while (this.boardElement.firstChild) {
    this.boardElement.removeChild(this.boardElement.firstChild)
  }
  // Add new children dynamically
}

// ❌ WRONG - Don't use innerHTML to create structure
this.container.innerHTML = '<div>content</div>' // Breaks styling
```

**Game Hosting Architecture (HPA-393; HPA-1292 unified the shell)** — one controller + one toast owner per screen. All 23 routes are `StandardGameShell` routes; `GameScreen` and the legacy `@cetus/ui` game chrome are retired. Session ownership (20 BaseGame + 3 handle) is independent of the (now single) shell:
- **20 BaseGame session consumers**: the island wires `@cetus/app-core` `useGameSession` over a `createBaseGameSession` adapter; its initializer mounts BaseGame + renderer and attaches exactly one `forwardBaseGameResults` 'end' listener for achievement/challenge toasts:
  - **16 screens on `useBaseGameScreen`** (Asteroid Drift, Chromatic Tide, Evader, Gravity Flip, Memory Matrix, Mine Grid, Path Navigator, Pattern Pulse, Potion Sorter, Quick Math, Reflex, Rhythm Reactor, Signal Switch, Snake, Sudoku, Word Scramble) — the 14 screens migrated off the retired `GameScreen` plus the Snake + Mine Grid pilots
  - **4 controller-owned BaseGame routes** (Tetris, 2048, Bejeweled, Bubble Shooter): `lib/games/<game>/controller.ts` (`mount(host, signal)`) owns only the board subtree lifetime and returns the existing init handle; the island owns HUD, sheets, tools and Records
- **3 handle-based session consumers**: the island wires `createHandleSession`; the legacy initializer keeps persistence (`saveGameScore`) and stays the one toast owner: Circuit Hacker, Ice Slide, Satellite Sync
- **Shell totals**: all **23 routes** are `StandardGameShell` routes (the 16 `useBaseGameScreen` screens above + the 4 controller-owned routes + the 3 handle routes)
- **Notification ownership**: the `AppNotifications` island in `AppLayout.astro` is the sole `window.showAchievementAward`/`window.showChallengeComplete` registrant; screens forward results to it and never register their own toast paths
- Astro responsibility per route: static page shell, chrome markup and the single `<XScreen client:load>` island — no root `<script>` game code

**Button State Management Pattern**:
Start/End controls no longer live in page DOM. `StandardGameShell` owns the transitions: screens call `handleStart` / `handleEndGame` (from `useBaseGameScreen` or their session adapter) and the shell's Start sheet, `ShellTools` and Results sheet reflect running/ended state — no manual `style.display` toggling.

### Services Architecture
- **Achievement Service**: Checks score thresholds and awards achievements automatically
- **Score Service**: Centralized score submission with achievement integration
- **Type Safety**: All services use strongly typed GameType and database interfaces

### UI Component System
All components follow consistent patterns:
- **TypeScript Props**: Strongly typed component interfaces
- **Variant System**: Button, Badge, Card variants via per-component variant maps merged with `cn` (`@cetus/ui`)
- **Sci-Fi Theme**: Neon glows, glass-morphism, holographic effects
- **Responsive Design**: Mobile-first with touch/hover states
- **Accessibility**: Focus management and ARIA attributes

Since HPA-379, reusable UI lives in `packages/ui` (React `@cetus/ui`); web-specific interactive owners are React islands under `apps/web/src/components/islands/` hydrated by Astro pages. `Navigation` and `Footer` remain Astro; since HPA-393 every game route hosts its own `games/*Screen.tsx` island (`GamePage.astro` removed).

### Tailwind Theme System
Sci-fi design system (Tailwind v4, CSS-first — there is no `tailwind.config.js`):
- **Semantic tokens**: `--cetus-*` variables live in `packages/tokens/theme.css` (`:root`, `.dark`, `.theme-abyssal` scopes) and are bridged to utilities via `@theme inline` in `apps/web/src/styles/global.css` — e.g. `bg-cetus-surface`, `text-cetus-ink`, `border-cetus-hairline`
- **Abyssal theme**: `.theme-abyssal` (homepage) retints via token swaps; HUD chrome lives in `global.css` (`.cetus-wordmark`, `.hud-bracket*`, `.cetus-grid-horizon`, `.cetus-cursor`, `.cetus-scanline`, `.cetus-particle`) with `prefers-reduced-motion` coverage
- **Color Palette**: Cyan/purple/pink gradients (abyssal swaps to teal/amber/magenta)
- **Typography**: Orbitron + Inter default; Fraunces italic wordmark under abyssal
- **Effects**: Glass surfaces via `bg-cetus-surface` + `backdrop-blur-*`, neon box-shadows, scanline overlay

## Testing Strategy

### Test Structure
- **Unit Tests**: `*.test.ts` files co-located with source code — except the mobile app: `apps/mobile/__tests__/` holds the jest-expo suites because files under `apps/mobile/app/` are Expo Router routes (a `*.test.tsx` there would be bundled as a screen)
- **Integration Tests**: API and database interaction testing
- **E2E Tests**: Playwright tests in `apps/web/e2e/` directory
- **Setup**: Global test setup in `src/test/setup.ts`
- **Coverage**: V8 coverage reports with HTML output
- **Environment**: jsdom for DOM testing with Testing Library

### Testing Patterns
- Database queries tested with in-memory SQLite
- Auth flows tested with mock sessions
- Game logic unit tests for core mechanics
- API endpoints tested with request/response mocking
- End-to-end user workflows tested with Playwright across browsers

## Development Guidelines

### Code Quality Standards
- **ESLint Rules**: TypeScript-specific rules with Astro plugin
- **Prettier**: Consistent formatting with Astro plugin
- **Husky**: Pre-commit hooks for linting and formatting
- **Unused Variables**: Warn on unused vars (prefix with `_` to ignore)
- **Type Safety**: Strict TypeScript with explicit any warnings

### Component Development
1. Use existing UI components from `packages/ui` (React `@cetus/ui`); add page-specific interactive owners as islands under `apps/web/src/components/islands/`
2. Follow TypeScript interface patterns for props
3. Apply sci-fi theme classes consistently
4. Implement responsive design with mobile-first approach
5. Use `cn()` utility for conditional styling
6. Add proper hover/focus states with accessibility

### Game Development
1. Follow modular game architecture pattern with consistent file structure
2. Use PixiJS for canvas-based games, DOM manipulation for others
3. Implement proper state management with TypeScript types
4. Add score tracking with database integration via `/api/scores` endpoint
5. Ensure mobile compatibility with touch/mouse event handling
6. Implement proper game state transitions and button state management
7. Integrate with achievement system for automatic progress tracking
8. All 23 games are fully implemented - focus on bug fixes and features
9. Test canvas functionality across devices (mobile/desktop)
10. Use game debug objects: `window.gameNameGame.getGame()` for debugging
11. Consider using Core Game Framework (BaseGame, BaseRenderer) for new games or refactoring

### Database Operations
1. Use Kysely for all database queries
2. Follow established patterns in `src/lib/server/db/queries.ts`
3. Add proper TypeScript types for new entities
4. Test database operations with unit tests
5. Handle migrations through Better Auth system

## Important Architecture Notes

- **Server-Side Rendering**: Astro SSR with Vercel adapter
- **Client Hydration**: Minimal client-side JavaScript for interactivity
- **Type Safety**: End-to-end TypeScript from database to UI
- **Error Handling**: Consistent error patterns across API routes
- **Performance**: Optimized with code splitting and lazy loading
- **Security**: CSRF protection, secure sessions, environment variables
- **Achievement System**: Code-based achievement definitions with 4 rarity tiers and automatic checking
- **Score Integration**: All games use centralized score service with achievement notifications
- **Game Count**: 23 fully implemented games (Tetris, Bubble Shooter, Memory Matrix, Quick Math, Word Scramble, Reflex, Sudoku, Bejeweled, Path Navigator, Evader, 2048, Snake, Circuit Hacker, Satellite Sync, Ice Slide, Mine Grid, Pattern Pulse, Gravity Flip, Potion Sorter, Signal Switch, Rhythm Reactor, Asteroid Drift, Chromatic Tide)
- **DOM vs Canvas**: Understand renderer types - DOM-based (Memory Matrix, Mine Grid, Pattern Pulse, Potion Sorter, Chromatic Tide) vs PixiJS Canvas (most games)
- **Debug Access**: Games expose debugging via `window.gameNameGame` for development inspection
- **Framework Patterns**: 20 of 23 games use `BaseGame` (framework-native). Circuit Hacker, Satellite Sync, and Ice Slide intentionally use a handle-based pattern (`createRunGuard` + manual `saveGameScore`) suited to their multi-phase/custom-state-machine game loops — this is a blessed pattern, not a migration debt.
- **Island Architecture**: since HPA-393 all 23 games are island-hosted (`<XScreen client:load>`) and since HPA-1292 all 23 routes are `StandardGameShell` routes (`GameScreen` retired; legacy `@cetus/ui` game chrome deleted; Start/Help/Records/Pause/Results = `dialog[data-game-sheet][data-sheet="…"]`) — session ownership: 16 BaseGame screens via `useBaseGameScreen` (incl. Snake + Mine Grid), 4 controller-owned BaseGame routes (Tetris, 2048, Bejeweled, Bubble Shooter) and 3 handle games (`createHandleSession`: Circuit Hacker, Ice Slide, Satellite Sync), with the 20 BaseGame consumers wired through `@cetus/app-core` (`useGameSession` + `createBaseGameSession`); game routes carry no root `<script>` game code and exactly one toast owner per screen.
- **Core Framework**: `src/lib/games/core/` provides BaseGame/BaseRenderer/RendererFactory consumers plus the web-only `notificationForwarder` (`forwardBaseGameResults`); the unused `GameInitializer` was deleted (HPA-393 Stage 5).

# important-instruction-reminders
Do what has been asked; nothing more, nothing less.
NEVER create files unless they're absolutely necessary for achieving your goal.
ALWAYS prefer editing an existing file to creating a new one.
NEVER proactively create documentation files (*.md) or README files. Only create documentation files if explicitly requested by the User.

## Key API Endpoints
All API routes follow Astro's file-based routing in `src/pages/api/`:

**Authentication** (`/api/auth/[...all]`):
- Handled by Better Auth - supports email/password and Google OAuth
- Session management and user account operations

**Scores** (`/api/scores`):
- `POST /api/scores` - Submit game score with automatic achievement checking
- `GET /api/scores/best` - Get user's best scores per game
- `GET /api/scores/history` - Get user's score history with pagination

**User** (`/api/user`):
- `POST /api/user/profile` - Update user profile (profile page reads session/auth data; there is no profile GET route)
- `POST /api/user/avatar` - Upload user avatar
- `POST /api/user/update-streaks` - Update user login streaks

**Leaderboard** (`/api/leaderboard`):
- `GET /api/leaderboard?gameId={game}` - Get top scores for a game

**Development** (`/api/dev`):
- `POST /api/dev/add-test-scores` - Add test data (dev only)
