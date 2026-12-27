import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { appRoot } from '@/test/app-root'

const reflexIslandMarkup = readFileSync(
    resolve(appRoot, 'src/components/islands/games/ReflexScreen.tsx'),
    'utf-8'
)
const evaderIslandMarkup = readFileSync(
    resolve(appRoot, 'src/components/islands/games/EvaderScreen.tsx'),
    'utf-8'
)
const circuitHackerIslandMarkup = readFileSync(
    resolve(appRoot, 'src/components/islands/games/CircuitHackerScreen.tsx'),
    'utf-8'
)
const circuitHackerRouteMarkup = readFileSync(
    resolve(appRoot, 'src/pages/circuit-hacker/index.astro'),
    'utf-8'
)
const satelliteSyncIslandMarkup = readFileSync(
    resolve(appRoot, 'src/components/islands/games/SatelliteSyncScreen.tsx'),
    'utf-8'
)
const satelliteSyncRouteMarkup = readFileSync(
    resolve(appRoot, 'src/pages/satellite-sync/index.astro'),
    'utf-8'
)
const bubbleShooterMarkup = readFileSync(
    resolve(appRoot, 'src/pages/bubble-shooter/index.astro'),
    'utf-8'
)
const bubbleShooterIslandMarkup = readFileSync(
    resolve(appRoot, 'src/components/islands/games/BubbleShooterScreen.tsx'),
    'utf-8'
)
const tetrisRouteMarkup = readFileSync(
    resolve(appRoot, 'src/pages/tetris/index.astro'),
    'utf-8'
)
const tetrisIslandMarkup = readFileSync(
    resolve(appRoot, 'src/components/islands/games/TetrisScreen.tsx'),
    'utf-8'
)
const game2048RouteMarkup = readFileSync(
    resolve(appRoot, 'src/pages/2048/index.astro'),
    'utf-8'
)
const game2048IslandMarkup = readFileSync(
    resolve(appRoot, 'src/components/islands/games/Game2048Screen.tsx'),
    'utf-8'
)
const bejeweledRouteMarkup = readFileSync(
    resolve(appRoot, 'src/pages/bejeweled/index.astro'),
    'utf-8'
)
const bejeweledIslandMarkup = readFileSync(
    resolve(appRoot, 'src/components/islands/games/BejeweledScreen.tsx'),
    'utf-8'
)
const iceSlideIslandMarkup = readFileSync(
    resolve(appRoot, 'src/components/islands/games/IceSlideScreen.tsx'),
    'utf-8'
)
const iceSlideRouteMarkup = readFileSync(
    resolve(appRoot, 'src/pages/ice-slide/index.astro'),
    'utf-8'
)
const mineGridIslandMarkup = readFileSync(
    resolve(appRoot, 'src/components/islands/games/MineGridScreen.tsx'),
    'utf-8'
)
const mineGridRouteMarkup = readFileSync(
    resolve(appRoot, 'src/pages/mine-grid/index.astro'),
    'utf-8'
)
const gravityFlipMarkup = readFileSync(
    resolve(appRoot, 'src/pages/gravity-flip/index.astro'),
    'utf-8'
)
const gravityFlipIslandMarkup = readFileSync(
    resolve(appRoot, 'src/components/islands/games/GravityFlipScreen.tsx'),
    'utf-8'
)
const asteroidDriftMarkup = readFileSync(
    resolve(appRoot, 'src/pages/asteroid-drift/index.astro'),
    'utf-8'
)
const asteroidDriftIslandMarkup = readFileSync(
    resolve(appRoot, 'src/components/islands/games/AsteroidDriftScreen.tsx'),
    'utf-8'
)
const chromaticTideIslandMarkup = readFileSync(
    resolve(appRoot, 'src/components/islands/games/ChromaticTideScreen.tsx'),
    'utf-8'
)
const chromaticTideRouteMarkup = readFileSync(
    resolve(appRoot, 'src/pages/chromatic-tide/index.astro'),
    'utf-8'
)
const memoryMatrixIslandMarkup = readFileSync(
    resolve(appRoot, 'src/components/islands/games/MemoryMatrixScreen.tsx'),
    'utf-8'
)
const memoryMatrixRouteMarkup = readFileSync(
    resolve(appRoot, 'src/pages/memory-matrix/index.astro'),
    'utf-8'
)
const sudokuIslandMarkup = readFileSync(
    resolve(appRoot, 'src/components/islands/games/SudokuScreen.tsx'),
    'utf-8'
)
const sudokuRouteMarkup = readFileSync(
    resolve(appRoot, 'src/pages/sudoku/index.astro'),
    'utf-8'
)

describe('Game board page markup', () => {
    it('moves Reflex and Evader onto the standard shell with no legacy chrome', () => {
        // Migrated islands (HPA-1292): shell-rendered board hosts, no
        // legacy overlay/error surfaces and no retired sidebar/stop ids.
        // Evader's touch D-pad is the shell DirectionPad dock now — the
        // legacy #dpad markup and its page-scoped CSS are gone (the dock
        // is rendered by the island, not the Astro route).
        for (const markup of [reflexIslandMarkup, evaderIslandMarkup]) {
            expect(markup).toContain('StandardGameShell')
            expect(markup).not.toContain('game-status')
            expect(markup).not.toContain('game-error')
            expect(markup).not.toContain('stop-btn')
        }
        expect(evaderIslandMarkup).toContain('DirectionPad')
        expect(evaderIslandMarkup).toContain('std-dock-touch-only')
        expect(evaderIslandMarkup).not.toContain('dpad-btn')
    })
})

describe('Bubble Shooter standard-shell route and copy', () => {
    it('sources rowAddInterval from config in the island and keeps Help copy there', () => {
        expect(bubbleShooterIslandMarkup).toMatch(
            /\{\s*rowAddInterval[^}]*\}\s*=\s*DEFAULT_BUBBLE_SHOOTER_CONFIG/
        )
        expect(bubbleShooterIslandMarkup).toContain(
            'connection to the ceiling fall too'
        )
        expect(bubbleShooterIslandMarkup).not.toContain(
            'New row appears after each shot'
        )
        // The migrated route is the thin standard-shell page: AppLayout +
        // GameBar + one island + rewardModal, with no legacy panels or
        // field-plate-era chrome/fonts.
        expect(bubbleShooterMarkup).toContain('rewardModal')
        expect(bubbleShooterMarkup).toContain('GameBar')
        expect(bubbleShooterMarkup).toContain('BubbleShooterScreen')
        expect(bubbleShooterMarkup).not.toContain('data-field-plate')
        expect(bubbleShooterMarkup).not.toContain('#field-sheet')
        expect(bubbleShooterMarkup).not.toContain('slot="notifications"')
        expect(bubbleShooterMarkup).not.toContain('@font-face')
        expect(bubbleShooterMarkup).not.toContain('intro-panel')
        expect(bubbleShooterIslandMarkup).not.toContain(
            'plate-width field-plate'
        )
        expect(bubbleShooterIslandMarkup).not.toContain('#field-sheet')
    })

    it('draws the canvas keyboard focus ring inside the clipped board host', () => {
        const focusRule = bubbleShooterMarkup.match(
            /#game-container canvas:focus-visible\s*\{([^}]*)\}/
        )?.[1]
        expect(focusRule).toContain('outline: 2px solid var(--cetus-accent)')
        expect(focusRule).toContain('outline-offset: -2px')
        expect(focusRule).not.toContain('box-shadow')
    })
})

describe('Tetris standard-shell route and markup', () => {
    it('is the thin standard-shell page with no legacy panels or fonts', () => {
        expect(tetrisRouteMarkup).toContain(
            "import TetrisScreen from '@/components/islands/games/TetrisScreen'"
        )
        expect(tetrisRouteMarkup).toContain('client:load')
        expect(tetrisRouteMarkup).not.toMatch(/<script[^>]*>/)
        expect(tetrisRouteMarkup).toContain('rewardModal')
        expect(tetrisRouteMarkup).toContain('GameBar')
        expect(tetrisRouteMarkup).not.toContain('data-field-plate')
        expect(tetrisRouteMarkup).not.toContain('#field-sheet')
        expect(tetrisRouteMarkup).not.toContain('slot="notifications"')
        expect(tetrisRouteMarkup).not.toContain('@font-face')
        expect(tetrisRouteMarkup).not.toContain('intro-panel')
    })

    it('keeps the well, trays, feedback and Start level option in the island', () => {
        expect(tetrisIslandMarkup).toContain('<StandardGameShell')
        expect(tetrisIslandMarkup).toContain('boardId="tetris-board"')
        expect(tetrisIslandMarkup).toContain(
            'boardAspect={TETRIS_BOARD_ASPECT}'
        )
        for (const id of [
            'tetris-container',
            'clear-flash',
            'line-feedback',
            'next-canvas',
            'hold-canvas',
            'hold-btn',
            'hold-state',
            'pause-btn',
        ]) {
            expect(tetrisIslandMarkup).toContain(`id="${id}"`)
        }
        for (const id of ['score', 'lines', 'level', 'tetris-best']) {
            expect(tetrisIslandMarkup).toContain(`id: '${id}'`)
        }
        expect(tetrisIslandMarkup).toContain('SegmentedOption')
        expect(tetrisIslandMarkup).toContain('tetris-starting-level')
        expect(tetrisIslandMarkup).toContain('CommissionSection')
        expect(tetrisIslandMarkup).not.toContain('plate-width field-plate')
        expect(tetrisIslandMarkup).not.toContain('data-sheet')
    })

    it('draws the Hold button keyboard focus ring inside the clipped board host', () => {
        const focusRule = tetrisRouteMarkup.match(
            /#hold-btn:focus-visible\s*\{([^}]*)\}/
        )?.[1]
        expect(focusRule).toContain('outline: 2px solid var(--cetus-accent)')
        expect(focusRule).toContain('outline-offset: -2px')
    })

    it('keeps a proportional non-CQ fallback for the full well-plus-trays composition', () => {
        const cqStart = tetrisRouteMarkup.indexOf('@supports (width: 1cqw)')
        expect(cqStart).toBeGreaterThan(0)
        const fallback = tetrisRouteMarkup.slice(0, cqStart)
        const containerQuery = tetrisRouteMarkup.slice(cqStart)
        expect(fallback).not.toMatch(/\d+(?:\.\d+)?cqh\b/)

        const rule = (css: string, selector: string) => {
            const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
            return (
                css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`))?.[1] ?? ''
            )
        }
        expect(rule(fallback, '.tetris-board')).toMatch(/width:\s*100%/)
        expect(rule(fallback, '.tetris-board')).toMatch(/height:\s*100%/)
        const frame = rule(fallback, '.plate-frame')
        expect(frame).toContain('width: 68.4211%')
        expect(frame).toContain('height: 100%')
        expect(frame).toContain('padding: 2.6316%')
        const trays = rule(fallback, '.piece-trays')
        expect(trays).toContain('width: 28.9474%')
        expect(trays).toContain('margin-left: 2.6316%')
        expect(rule(fallback, '.piece-tray')).toContain('padding: 4.0909%')
        expect(rule(fallback, '.piece-tray + .piece-tray')).toContain(
            'margin-top: 6.8182%'
        )
        expect(rule(fallback, '.piece-tray canvas')).toContain(
            'margin-top: 3.9604%'
        )
        expect(rule(fallback, '#clear-flash')).toContain('inset: 2% 3.8462%')

        // Deterministic geometry: host height H = W / 0.76, so the frame is
        // 52/76 W wide with 2/76 W padding on every side and the remaining
        // 22/76 W plus 2/76 W gap hold both trays inside the host width.
        const frameWidth = 68.4211 / 100
        const framePadding = 2.6316 / 100
        const trayWidth = 28.9474 / 100
        const frameHeight = 1 / 0.76
        const wellWidth = frameWidth - 2 * framePadding
        const wellHeight = frameHeight - 2 * framePadding
        expect(wellWidth / wellHeight).toBeCloseTo(0.5, 3)
        expect(frameWidth + framePadding + trayWidth).toBeCloseTo(1, 4)

        expect(containerQuery).toContain('container-type: size')
        expect(containerQuery).toContain('width: 52cqh')
        expect(containerQuery).toContain('padding: 2cqh')
        expect(containerQuery).toContain('width: 22cqh')
        expect(containerQuery).toContain('margin-left: 2cqh')
        expect(containerQuery).toContain('inset: 2cqh')
        expect(containerQuery).toContain('padding: 0.9cqh')
        expect(containerQuery).toContain('margin-top: 1.5cqh')
        expect(containerQuery).toContain('margin-top: 0.8cqh')
    })
})

describe('2048 standard-shell route and markup', () => {
    it('is the thin standard-shell page with no legacy panels or fonts', () => {
        expect(game2048RouteMarkup).toContain(
            "import Game2048Screen from '@/components/islands/games/Game2048Screen'"
        )
        expect(game2048RouteMarkup).toContain('client:load')
        expect(game2048RouteMarkup).not.toMatch(/<script[^>]*>/)
        expect(game2048RouteMarkup).toContain('rewardModal')
        expect(game2048RouteMarkup).toContain('GameBar')
        expect(game2048RouteMarkup).not.toContain('data-field-plate')
        expect(game2048RouteMarkup).not.toContain('#field-sheet')
        expect(game2048RouteMarkup).not.toContain('slot="notifications"')
        expect(game2048RouteMarkup).not.toContain('@font-face')
        expect(game2048RouteMarkup).not.toContain('rule-figure')
    })

    it('keeps the board host, dock row, ladder and decision hooks in the island', () => {
        expect(game2048IslandMarkup).toContain('<StandardGameShell')
        expect(game2048IslandMarkup).toContain('boardId="game-2048-container"')
        for (const id of [
            'merge-feedback',
            'board-warning',
            'undo-btn',
            'undos-left',
            'pause-btn',
            'game-status',
        ]) {
            expect(game2048IslandMarkup).toContain(`id="${id}"`)
        }
        for (const id of ['score-display', 'game2048-best', 'next-target']) {
            expect(game2048IslandMarkup).toContain(`id: '${id}'`)
        }
        // The seven-rung ascent ladder renders from the same [64…4096]
        // constant the route frontmatter carried pre-migration.
        expect(game2048IslandMarkup).toContain(
            'const ladder = [64, 128, 256, 512, 1024, 2048, 4096]'
        )
        expect(game2048IslandMarkup).toContain('data-milestone={value}')
        // The decision replaces PauseSheet in the Pause slot; the undo
        // budget is a next-run Pause preference; Records reuses commission.
        expect(game2048IslandMarkup).toContain('getDecision')
        expect(game2048IslandMarkup).toContain('acknowledgeWin')
        expect(game2048IslandMarkup).toContain('undoFromDecision')
        expect(game2048IslandMarkup).toContain('SegmentedOption')
        expect(game2048IslandMarkup).toContain('2048-undos')
        expect(game2048IslandMarkup).toContain('CommissionSection')
        expect(game2048IslandMarkup).not.toContain('plate-width field-plate')
        expect(game2048IslandMarkup).not.toContain('data-sheet')
    })

    it('draws the canvas keyboard focus ring inside the clipped board host', () => {
        const focusRule = game2048RouteMarkup.match(
            /#game-2048-container canvas:focus-visible\s*\{([^}]*)\}/
        )?.[1]
        expect(focusRule).toContain('outline: none')
        expect(focusRule).toContain(
            'box-shadow: inset 0 0 0 2px var(--cetus-accent)'
        )
        expect(focusRule).not.toContain('outline-offset')
        expect(game2048RouteMarkup).toContain('@media (forced-colors: active)')
        expect(game2048RouteMarkup).toContain('outline: 2px solid CanvasText')
        expect(game2048RouteMarkup).toContain('outline-offset: -2px')
    })
})

describe('Bejeweled standard-shell route and markup', () => {
    it('is the thin standard-shell page with no legacy panels or fonts', () => {
        expect(bejeweledRouteMarkup).toContain(
            "import BejeweledScreen from '@/components/islands/games/BejeweledScreen'"
        )
        expect(bejeweledRouteMarkup).toContain('client:load')
        expect(bejeweledRouteMarkup).not.toMatch(/<script[^>]*>/)
        expect(bejeweledRouteMarkup).toContain('rewardModal')
        expect(bejeweledRouteMarkup).toContain('GameBar')
        expect(bejeweledRouteMarkup).not.toContain('data-field-plate')
        expect(bejeweledRouteMarkup).not.toContain('#field-sheet')
        expect(bejeweledRouteMarkup).not.toContain('slot="notifications"')
        expect(bejeweledRouteMarkup).not.toContain('@font-face')
        expect(bejeweledRouteMarkup).not.toContain('intro-panel')
    })

    it('keeps the board host, Hint dock and HUD hooks in the island', () => {
        expect(bejeweledIslandMarkup).toContain('boardId="bejeweled-container"')
        for (const id of ['time-remaining', 'score', 'moves', 'max-combo']) {
            expect(bejeweledIslandMarkup).toContain(`id: '${id}'`)
        }
        for (const id of ['board-notice', 'hint-btn', 'pause-btn']) {
            expect(bejeweledIslandMarkup).toContain(`id="${id}"`)
        }
        expect(bejeweledIslandMarkup).not.toContain('cascade-pips')
        expect(bejeweledIslandMarkup).not.toContain('plate-width field-plate')
        expect(bejeweledIslandMarkup).not.toContain('#field-sheet')
        expect(bejeweledIslandMarkup).toContain('CommissionSection')
    })

    it('draws the canvas keyboard focus ring inside the clipped board host', () => {
        const focusRule = bejeweledRouteMarkup.match(
            /#bejeweled-container canvas:focus-visible\s*\{([^}]*)\}/
        )?.[1]
        expect(focusRule).toContain('outline: 2px solid var(--cetus-accent)')
        expect(focusRule).toContain('outline-offset: -2px')
        expect(focusRule).not.toContain('box-shadow')
    })
})

describe('Ice Slide island markup', () => {
    it('keeps the thin shell route with GameBar, signedIn, and the ?mode= preselection', () => {
        expect(iceSlideRouteMarkup).toContain(
            "import IceSlideScreen from '@/components/islands/games/IceSlideScreen'"
        )
        expect(iceSlideRouteMarkup).toContain('client:load')
        expect(iceSlideRouteMarkup).toContain('GameBar')
        expect(iceSlideRouteMarkup).toContain('rewardModal')
        expect(iceSlideRouteMarkup).toContain('signedIn={Boolean(user)}')
        expect(iceSlideRouteMarkup).toContain('initialMode={initialMode}')
        expect(iceSlideRouteMarkup).toContain("searchParams.get('mode')")
        expect(iceSlideRouteMarkup).not.toMatch(/<script[^>]*>/)
        expect(iceSlideRouteMarkup).not.toContain('navigation={[')
    })

    it('keeps the shell, Start-sheet Mode segments, HUD ids, and the frozen in-board ids in the island', () => {
        // The island renders the standard shell (HPA-1292, handle pattern):
        // the mode selector became the Start sheet's SegmentedOption, the
        // Daily ranking moved into the Records sheet's children slot, and
        // the in-board overlays/panels/summaries keep their frozen ids.
        const markup = iceSlideIslandMarkup
        expect(markup).toContain('<StandardGameShell')
        expect(markup).toContain('id="game-canvas-container"')
        // Mode is the Start sheet's SegmentedOption fed from the three
        // playable modes (rendered via value: mode).
        expect(markup).toContain('name="ice-slide-mode"')
        expect(markup).toContain(
            "(['campaign', 'daily', 'expedition'] as const)"
        )
        expect(markup).toContain('options={MODE_OPTIONS}')
        // The same-run replay stays a dedicated Start-sheet action
        // (Play Again / Retry Seed), and R22 restores the named fresh-seed
        // action for a finished Expedition run.
        expect(markup).toContain('id="play-again-btn"')
        expect(markup).toContain("'Retry Seed'")
        expect(markup).toContain('id="new-expedition-btn"')
        expect(markup).toContain('New Expedition')
        // HUD ids are supplied through ShellHudItem.id (Score, Level,
        // Moves, Crystals — no timer bar).
        for (const id of [
            'ice-slide-score',
            'ice-slide-level',
            'ice-slide-moves',
            'ice-slide-crystals',
        ]) {
            expect(markup).toContain(`id: '${id}'`)
        }
        expect(markup).toContain('timerFraction={null}')
        // The manual stop survives through the shared running-only End
        // run tool; ShellTools owns its accessible name and key contract.
        expect(markup).toContain('<ShellTools')
        expect(markup).toContain('onEndGame={stopGame}')
        // The Daily ranking lives in the Records sheet's children slot,
        // owned by the controller-rendering child.
        expect(markup).toContain('<DailyRankingSection')
        expect(markup).toContain('createDailyLeaderboardController')
        for (const id of [
            'daily-leaderboard',
            'daily-leaderboard-date',
            'daily-leaderboard-signed-out',
            'daily-leaderboard-loading',
            'daily-leaderboard-empty',
            'daily-leaderboard-unavailable',
            'daily-leaderboard-rows',
        ]) {
            expect(markup).toContain(`id="${id}"`)
        }
        expect(markup).toContain('id="daily-meta"')
        expect(markup).toContain('id="daily-date"')
        expect(markup).toContain('id="daily-reset"')
        expect(markup).toContain('id="daily-stage-progress"')
        expect(markup).toContain('id="stage-clear-overlay"')
        expect(markup).toContain('id="stage-clear-continue-btn"')
        expect(markup).toContain('id="run-final-stage-result"')
        expect(markup).toContain('id="run-final-heading"')
        expect(markup).toContain('id="run-final-clear"')
        expect(markup).toContain('id="run-final-efficient"')
        expect(markup).toContain('id="run-final-bonus"')
        expect(markup).toContain('id="expedition-route-choice-overlay"')
        expect(markup).toContain('id="expedition-safe-btn"')
        expect(markup).toContain('id="expedition-risk-btn"')
        expect(markup).toContain('id="expedition-undo-btn"')
        expect(markup).toMatch(
            /id="expedition-route-choice-overlay"[^>]*className="[^"]*hidden/
        )
        // Route-choice buttons carry the game-key passthrough marker (the
        // DirectionPad pattern) next to their frozen ids.
        expect(markup).toMatch(
            /id="expedition-safe-btn"\s*type="button"\s*data-game-key-passthrough/
        )
        expect(markup).toMatch(
            /id="expedition-risk-btn"\s*type="button"\s*data-game-key-passthrough/
        )
        const expeditionStars = markup.match(
            /<span id="expedition-stars">([\s\S]*?)<\/span>/
        )?.[1]
        expect(expeditionStars).toBe('Stars 0 / —')
        expect(expeditionStars).not.toContain('/ 18')
        expect(markup).toContain('id="expedition-meta"')
        expect(markup).toContain('id="expedition-seed"')
        expect(markup).toContain('id="expedition-stage-progress"')
        expect(markup).toContain('id="expedition-stars"')
        expect(markup).toContain('id="expedition-attempts"')
        expect(markup).toContain('id="expedition-objective-clear"')
        expect(markup).toContain('id="expedition-objective-efficient"')
        expect(markup).toContain('id="expedition-objective-bonus"')
        expect(markup).toContain('id="expedition-summary"')
        expect(markup).toContain('id="expedition-summary-seed"')
        expect(markup).toContain('id="expedition-summary-progress"')
        expect(markup).toContain('id="expedition-summary-stars"')
        expect(markup).toContain('id="expedition-summary-moves"')
        expect(markup).toContain('id="expedition-summary-crystals"')
        expect(markup).toContain('id="expedition-summary-attempts"')
        expect(markup).toContain('id="expedition-summary-time"')
        // R21: the run-final summaries are Results-sheet content — their
        // JSX sits inside the results case, above <ResultsSheet>.
        expect(markup).toMatch(
            /case 'results':[\s\S]*id="run-final-stage-result"[\s\S]*<ResultsSheet/
        )
        // Removed legacy chrome stays removed (`new-expedition-btn` is a
        // named Start-sheet action again per R22, so only the true dead
        // ids are listed).
        for (const id of [
            'game-status',
            'ice-slide-mode-selector',
            'end-btn',
            'change-mode-btn',
            'game-over-overlay',
        ]) {
            expect(markup).not.toContain(`id="${id}"`)
        }
    })
})

const patternPulseIslandMarkup = readFileSync(
    resolve(appRoot, 'src/components/islands/games/PatternPulseScreen.tsx'),
    'utf-8'
)
const patternPulseRouteMarkup = readFileSync(
    resolve(appRoot, 'src/pages/pattern-pulse/index.astro'),
    'utf-8'
)

const pathNavigatorIslandMarkup = readFileSync(
    resolve(appRoot, 'src/components/islands/games/PathNavigatorScreen.tsx'),
    'utf-8'
)
const pathNavigatorRouteMarkup = readFileSync(
    resolve(appRoot, 'src/pages/path-navigator/index.astro'),
    'utf-8'
)

describe('Path Navigator island markup', () => {
    it('keeps the thin shell route with GameBar and signedIn', () => {
        expect(pathNavigatorRouteMarkup).toContain(
            "import PathNavigatorScreen from '@/components/islands/games/PathNavigatorScreen'"
        )
        expect(pathNavigatorRouteMarkup).toContain('client:load')
        expect(pathNavigatorRouteMarkup).toContain('GameBar')
        expect(pathNavigatorRouteMarkup).toContain('rewardModal')
        expect(pathNavigatorRouteMarkup).toContain('signedIn={Boolean(user)}')
        expect(pathNavigatorRouteMarkup).not.toMatch(/<script[^>]*>/)
        expect(pathNavigatorRouteMarkup).not.toContain('navigation={[')
    })

    it('renders the standard shell with no fixed 800×600 board and no legacy chrome', () => {
        expect(pathNavigatorIslandMarkup).toContain('StandardGameShell')
        expect(pathNavigatorIslandMarkup).toContain(
            'boardId="path-navigator-container"'
        )
        expect(pathNavigatorIslandMarkup).toContain('boardAspect={4 / 3}')
        expect(pathNavigatorIslandMarkup).toContain('boardMaxPx={800}')
        expect(pathNavigatorIslandMarkup).toContain('<DirectionPad')
        expect(pathNavigatorIslandMarkup).toContain('std-dock-touch-only')
        expect(pathNavigatorIslandMarkup).toContain('REPEAT_MS')
        for (const id of [
            "id: 'path-navigator-score'",
            "id: 'path-navigator-time'",
            "id: 'path-navigator-level'",
        ]) {
            expect(pathNavigatorIslandMarkup).toContain(id)
        }
        // The fixed 800×600 container box is gone (the canvas now fits
        // .std-board-host via the initializer's 100%/auto styling).
        expect(pathNavigatorIslandMarkup).not.toContain('width: 800')
        expect(pathNavigatorIslandMarkup).not.toContain('height: 600')
        // Retired chrome ids and the stale mouse help text have no shell
        // replacement (the shell keeps its own #start-btn / #final-score).
        expect(pathNavigatorIslandMarkup).not.toContain('id="level"')
        expect(pathNavigatorIslandMarkup).not.toContain('levels-completed')
        expect(pathNavigatorIslandMarkup).not.toContain('total-time')
        expect(pathNavigatorIslandMarkup).not.toContain('game-over-overlay')
        expect(pathNavigatorIslandMarkup).not.toContain('id="end-btn"')
        expect(pathNavigatorIslandMarkup).not.toContain('mouse')
    })
})

describe('Mine Grid island markup', () => {
    it('keeps the shell board host in the island and the route thin', () => {
        expect(mineGridRouteMarkup).toContain(
            "import MineGridScreen from '@/components/islands/games/MineGridScreen'"
        )
        expect(mineGridRouteMarkup).toContain('client:load')
        expect(mineGridRouteMarkup).not.toMatch(/<script[^>]*>/)
        // The island renders the standard shell (HPA-1293): the outer
        // mine-grid-container wrapper is gone by design; the renderer's
        // stable grid host id survives inside the shell's board slot.
        expect(mineGridIslandMarkup).toContain('StandardGameShell')
        expect(mineGridIslandMarkup).toContain('id="mine-grid-board"')
        expect(mineGridIslandMarkup).not.toContain('id="mine-grid-container"')
    })
})

describe('Circuit Hacker island markup', () => {
    it('keeps the thin route with the island import and no root script', () => {
        expect(circuitHackerRouteMarkup).toContain(
            "import CircuitHackerScreen from '@/components/islands/games/CircuitHackerScreen'"
        )
        expect(circuitHackerRouteMarkup).toContain('client:load')
        expect(circuitHackerRouteMarkup).not.toMatch(/<script[^>]*>/)
    })

    it('keeps the shell canvas host, Start difficulty segments, HUD ids, and the End run tool in the island', () => {
        // The island renders the standard shell (HPA-1293): the canvas
        // host keeps its frozen id inside the shell's board slot; the
        // legacy overlays, difficulty select and stop button are gone by
        // design.
        expect(circuitHackerIslandMarkup).toContain('<StandardGameShell')
        expect(circuitHackerIslandMarkup).toContain(
            'id="game-canvas-container"'
        )
        // Difficulty is the Start sheet's SegmentedOption fed from the
        // four tier values (rendered via value: difficulty).
        expect(circuitHackerIslandMarkup).toContain(
            'name="circuit-hacker-difficulty"'
        )
        expect(circuitHackerIslandMarkup).toContain(
            "(['easy', 'medium', 'hard', 'expert'] as const)"
        )
        expect(circuitHackerIslandMarkup).toContain(
            'options={DIFFICULTY_OPTIONS}'
        )
        // HUD ids are supplied through ShellHudItem.id; the Results stats
        // carry no ids (label/value rows rendered by ResultsSheet).
        for (const id of [
            'circuit-hacker-score',
            'circuit-hacker-time',
            'circuit-hacker-rotations',
        ]) {
            expect(circuitHackerIslandMarkup).toContain(`id: '${id}'`)
        }
        // The manual stop survives as the running-only "End run" title-row
        // tool (accessible name string).
        expect(circuitHackerIslandMarkup).toContain('aria-label="End run"')
        // Removed legacy chrome stays removed.
        for (const id of [
            'game-status',
            'game-error',
            'difficulty-select',
            'stop-btn',
        ]) {
            expect(circuitHackerIslandMarkup).not.toContain(id)
        }
        expect(circuitHackerIslandMarkup).not.toContain('showScore: false')
    })
})

describe('Satellite Sync island markup', () => {
    it('keeps the shell route thin: GameBar, rewardModal, signedIn and no root script', () => {
        expect(satelliteSyncRouteMarkup).toContain(
            "import SatelliteSyncScreen from '@/components/islands/games/SatelliteSyncScreen'"
        )
        expect(satelliteSyncRouteMarkup).toContain('client:load')
        expect(satelliteSyncRouteMarkup).toContain('GameBar')
        expect(satelliteSyncRouteMarkup).toContain('rewardModal')
        expect(satelliteSyncRouteMarkup).toContain('signedIn={Boolean(user)}')
        expect(satelliteSyncRouteMarkup).not.toMatch(/<script[^>]*>/)
        expect(satelliteSyncRouteMarkup).not.toContain('navigation={[')
    })

    it('renders the standard shell with the End run tool and no legacy chrome', () => {
        // Handle-based StandardGameShell island (HPA-1292): the square
        // 520px board host, the nonpausable End run tool, HUD ids and the
        // legacy overlay headlines. No legacy GameScreen wrapper, no
        // pre-start prompt, no error banner, no start/end button pair, no
        // legacy overlay ids (the shell renders #start-btn and
        // #final-score through its sheets).
        expect(satelliteSyncIslandMarkup).toContain('StandardGameShell')
        expect(satelliteSyncIslandMarkup).not.toContain('GameScreen')
        expect(satelliteSyncIslandMarkup).toContain('<ShellTools')
        expect(satelliteSyncIslandMarkup).toContain('onEndGame={stopGame}')
        expect(satelliteSyncIslandMarkup).toContain('boardAspect={1}')
        expect(satelliteSyncIslandMarkup).toContain('boardMaxPx={520}')
        for (const id of [
            'game-canvas-container',
            'satellite-sync-score',
            'satellite-sync-time',
            'satellite-sync-level',
            'satellite-sync-combo',
        ]) {
            expect(satelliteSyncIslandMarkup).toContain(id)
        }
        // The frozen overlay headlines survive as Results headings.
        expect(satelliteSyncIslandMarkup).toContain('MISSION COMPLETE!')
        expect(satelliteSyncIslandMarkup).toContain("TIME'S UP!")
        // Removed legacy chrome stays removed.
        for (const id of [
            'game-status',
            'game-error',
            'start-btn',
            'end-btn',
            'game-over-overlay',
            'final-score',
        ]) {
            expect(satelliteSyncIslandMarkup).not.toContain(id)
        }
        // The active level's budget divides the timer bar — the levels
        // array is imported, never hardcoded.
        expect(satelliteSyncIslandMarkup).toContain('SATELLITE_SYNC_LEVELS')
    })
})

describe('Pattern Pulse island markup', () => {
    it('keeps the shell route thin and the static pad board in the island', () => {
        expect(patternPulseRouteMarkup).toContain(
            "import PatternPulseScreen from '@/components/islands/games/PatternPulseScreen'"
        )
        expect(patternPulseRouteMarkup).toContain('client:load')
        expect(patternPulseRouteMarkup).toContain('GameBar')
        expect(patternPulseRouteMarkup).toContain('rewardModal')
        expect(patternPulseRouteMarkup).toContain('signedIn={Boolean(user)}')
        expect(patternPulseRouteMarkup).not.toMatch(/<script[^>]*>/)
        expect(patternPulseRouteMarkup).not.toContain('navigation={[')
        // The board styles the DOM pads need stay on the route (global —
        // island-rendered elements never match Astro-scoped styles).
        expect(patternPulseRouteMarkup).toContain('.pattern-pulse-pad')
    })

    it('renders the standard shell square board with the 2×2 pads and status line, no legacy chrome', () => {
        expect(patternPulseIslandMarkup).toContain('StandardGameShell')
        expect(patternPulseIslandMarkup).toContain(
            'boardId="pattern-pulse-container"'
        )
        expect(patternPulseIslandMarkup).toContain('boardAspect={1}')
        expect(patternPulseIslandMarkup).toContain('boardMaxPx={520}')
        expect(patternPulseIslandMarkup).toContain('id="pattern-pulse-board"')
        expect(
            patternPulseIslandMarkup.match(/data-pattern-pad="[0-3]"/g)
        ).toHaveLength(4)
        // Dock rule 1: the pads are buttons in the board slot — the marker
        // keeps a clicked/Tab-focused pad from swallowing keys 1–4.
        expect(
            patternPulseIslandMarkup.match(/data-game-key-passthrough/g)
        ).toHaveLength(4)
        // No JS key path on the pads: their only keyboard activation is the
        // browser's native click synthesis (one click per Enter/Space); the
        // numeric routing itself lives in the initializer's document handler.
        expect(patternPulseIslandMarkup).not.toMatch(/onKeyDown/)
        expect(patternPulseIslandMarkup).toContain('id="pattern-status"')
        // Legacy overlay chrome is gone; the pads are the board, not a
        // dock.
        expect(patternPulseIslandMarkup).not.toContain('game-over-overlay')
        expect(patternPulseIslandMarkup).not.toContain('std-dock')
    })
})

describe('Gravity Flip island markup', () => {
    it('keeps the shell route thin with the canvas CSS and no root script', () => {
        expect(gravityFlipMarkup).toContain(
            "import GravityFlipScreen from '@/components/islands/games/GravityFlipScreen'"
        )
        expect(gravityFlipMarkup).toContain('client:load')
        expect(gravityFlipMarkup).toContain('signedIn={Boolean(user)}')
        expect(gravityFlipMarkup).toContain('<GameBar />')
        expect(gravityFlipMarkup).not.toMatch(/<script[^>]*>/)
        // Board CSS stays on the route (island-rendered canvas).
        expect(gravityFlipMarkup).toContain('#gravity-flip-canvas canvas')
    })

    it('keeps the shell HUD, board, and status ids and drops the legacy ids', () => {
        // Board ids moved into the island (HPA-393) with the class
        // attribute spelled className in TSX; the host id rides the shell's
        // boardId prop.
        expect(gravityFlipIslandMarkup).toContain(
            'boardId="gravity-flip-container"'
        )
        for (const id of ['gravity-flip-canvas', 'gravity-flip-status']) {
            expect(gravityFlipIslandMarkup).toContain(`id="${id}"`)
        }
        for (const id of [
            'gravity-flip-score',
            'gravity-flip-time',
            'gravity-flip-stars',
            'gravity-flip-distance',
        ]) {
            expect(gravityFlipIslandMarkup).toContain(`'${id}'`)
        }
        // The dock Flip button replaces the bespoke initializer-wired
        // #flip-btn; the wide Pixi board keeps its 5/2 aspect + 800px cap.
        expect(gravityFlipIslandMarkup).toContain('data-game-key-passthrough')
        expect(gravityFlipIslandMarkup).toContain('game?.flipGravity()')
        expect(gravityFlipIslandMarkup).toContain('boardAspect={5 / 2}')
        expect(gravityFlipIslandMarkup).toContain('boardMaxPx={800}')
        expect(gravityFlipIslandMarkup).not.toContain('id="flip-btn"')
        expect(gravityFlipIslandMarkup).not.toContain('id="end-btn"')
        expect(gravityFlipIslandMarkup).not.toContain('id="reset-btn"')
        expect(gravityFlipIslandMarkup).not.toContain('id="gravity-direction"')
        expect(gravityFlipIslandMarkup).not.toContain('id="world-speed"')
    })
})

describe('Asteroid Drift island markup', () => {
    it('keeps the shell route thin with the board CSS and no D-pad styles', () => {
        expect(asteroidDriftMarkup).toContain(
            "import AsteroidDriftScreen from '@/components/islands/games/AsteroidDriftScreen'"
        )
        expect(asteroidDriftMarkup).toContain('client:load')
        expect(asteroidDriftMarkup).toContain('GameBar')
        expect(asteroidDriftMarkup).toContain('rewardModal')
        expect(asteroidDriftMarkup).toContain('signedIn={Boolean(user)}')
        expect(asteroidDriftMarkup).not.toMatch(/<script[^>]*>/)
        expect(asteroidDriftMarkup).not.toContain('navigation={[')
        // The canvas sizing stays; the legacy D-pad CSS is gone (the dock
        // is the shell's shared DirectionPad, shell-styled).
        expect(asteroidDriftMarkup).toContain('#asteroid-drift-canvas canvas')
        expect(asteroidDriftMarkup).not.toContain('dpad-btn')
        expect(asteroidDriftMarkup).not.toContain('asteroid-drift-dpad')
    })

    it('renders the standard shell board and DirectionPad dock with no legacy chrome', () => {
        // Board host + canvas host + live region keep their frozen ids;
        // HUD stats, D-pad controls and final-stat ids moved onto the
        // standard shell (HPA-1292).
        expect(asteroidDriftIslandMarkup).toContain('StandardGameShell')
        expect(asteroidDriftIslandMarkup).toContain(
            'boardId="asteroid-drift-container"'
        )
        for (const id of ['asteroid-drift-canvas', 'asteroid-drift-status']) {
            expect(asteroidDriftIslandMarkup).toContain(`id="${id}"`)
        }
        for (const id of [
            "id: 'asteroid-drift-score'",
            "id: 'asteroid-drift-time'",
            "id: 'asteroid-drift-orbs'",
            "id: 'asteroid-drift-speed'",
        ]) {
            expect(asteroidDriftIslandMarkup).toContain(id)
        }
        expect(asteroidDriftIslandMarkup).toContain('<DirectionPad')
        expect(asteroidDriftIslandMarkup).toContain('std-dock-touch-only')
        expect(asteroidDriftIslandMarkup).toContain('pressDirection')
        expect(asteroidDriftIslandMarkup).toContain('releaseDirection')
        expect(asteroidDriftIslandMarkup).toContain('boardAspect={5 / 3}')
        expect(asteroidDriftIslandMarkup).toContain('boardMaxPx={800}')
        expect(asteroidDriftIslandMarkup).toContain('maxSpeed')
        // Retired chrome: legacy D-pad, custom control card and overlay.
        expect(asteroidDriftIslandMarkup).not.toContain('asteroid-drift-dpad')
        expect(asteroidDriftIslandMarkup).not.toContain('data-direction')
        expect(asteroidDriftIslandMarkup).not.toContain('dpad-btn')
        expect(asteroidDriftIslandMarkup).not.toContain('id="reset-btn"')
        expect(asteroidDriftIslandMarkup).not.toContain('game-over-overlay')
    })
})

describe('Chromatic Tide island markup', () => {
    it('keeps the flood-fill board and live status in the island, the dock color buttons, and the route thin', () => {
        expect(chromaticTideRouteMarkup).toContain(
            "import ChromaticTideScreen from '@/components/islands/games/ChromaticTideScreen'"
        )
        expect(chromaticTideRouteMarkup).toContain('client:load')
        expect(chromaticTideRouteMarkup).toContain('signedIn={Boolean(user)}')
        expect(chromaticTideRouteMarkup).toContain('<GameBar />')
        expect(chromaticTideRouteMarkup).toContain('rewardModal')
        expect(chromaticTideRouteMarkup).not.toMatch(/<script[^>]*>/)
        // The color-button CSS is gone with the in-board control strip; the
        // board-cell identity styles stay (renderer-created elements).
        expect(chromaticTideRouteMarkup).toContain('.chromatic-tide-cell')
        expect(chromaticTideRouteMarkup).not.toContain('.chromatic-tide-color')

        expect(chromaticTideIslandMarkup).toContain('StandardGameShell')
        expect(chromaticTideIslandMarkup).toContain('id="chromatic-tide-board"')
        expect(chromaticTideIslandMarkup).toContain(
            'id="chromatic-tide-status"'
        )
        expect(chromaticTideIslandMarkup).toContain('aria-live="polite"')
        expect(
            chromaticTideIslandMarkup.match(
                /color: '(teal|amber|magenta|ice|green)'/g
            )
        ).toHaveLength(5)
        // The five dock color buttons replace the in-board control strip.
        expect(chromaticTideIslandMarkup).toContain('data-tide-color={color}')
        expect(chromaticTideIslandMarkup).toContain('data-game-key-passthrough')
        expect(chromaticTideIslandMarkup).toContain('game?.chooseColor(color)')
        expect(chromaticTideIslandMarkup).toContain('boardAspect={1}')
        expect(chromaticTideIslandMarkup).toContain('boardMaxPx={560}')
        expect(chromaticTideIslandMarkup).not.toContain(
            'id="chromatic-tide-colors"'
        )
        expect(chromaticTideIslandMarkup).not.toContain('chromatic-tide-color"')
        expect(chromaticTideIslandMarkup).not.toContain('game-over-overlay')

        const boardTag = chromaticTideIslandMarkup.match(
            /<div[^>]*id="chromatic-tide-board"[^>]*>/
        )?.[0]
        expect(boardTag).toBeDefined()
        expect(boardTag).not.toContain('role="grid"')
        expect(boardTag).toContain('aria-hidden="true"')
    })
})

describe('Memory Matrix island markup', () => {
    it('keeps the shell route thin and the card grid fluid (no fixed 640×480)', () => {
        expect(memoryMatrixRouteMarkup).toContain(
            "import MemoryMatrixScreen from '@/components/islands/games/MemoryMatrixScreen'"
        )
        expect(memoryMatrixRouteMarkup).toContain('client:load')
        expect(memoryMatrixRouteMarkup).toContain('signedIn={Boolean(user)}')
        expect(memoryMatrixRouteMarkup).toContain('<GameBar />')
        expect(memoryMatrixRouteMarkup).toContain('rewardModal')
        expect(memoryMatrixRouteMarkup).not.toMatch(/<script[^>]*>/)

        expect(memoryMatrixIslandMarkup).toContain('StandardGameShell')
        expect(memoryMatrixIslandMarkup).toContain(
            'boardId="memory-matrix-container"'
        )
        expect(memoryMatrixIslandMarkup).toContain('id="memory-board"')
        expect(memoryMatrixIslandMarkup).toContain('boardAspect={4 / 3}')
        expect(memoryMatrixIslandMarkup).toContain('boardMaxPx={640}')
        // The fixed inline style that overflowed 390px phones is gone; the
        // grid sizes fluidly inside the 4/3 host.
        expect(memoryMatrixIslandMarkup).not.toContain('width: 640')
        expect(memoryMatrixIslandMarkup).not.toContain('height: 480')
        expect(memoryMatrixIslandMarkup).not.toContain('game-over-overlay')
    })
})

const potionSorterIslandMarkup = readFileSync(
    resolve(appRoot, 'src/components/islands/games/PotionSorterScreen.tsx'),
    'utf-8'
)
const potionSorterRouteMarkup = readFileSync(
    resolve(appRoot, 'src/pages/potion-sorter/index.astro'),
    'utf-8'
)

const signalSwitchIslandMarkup = readFileSync(
    resolve(appRoot, 'src/components/islands/games/SignalSwitchScreen.tsx'),
    'utf-8'
)
const signalSwitchMarkup = readFileSync(
    resolve(appRoot, 'src/pages/signal-switch/index.astro'),
    'utf-8'
)
const rhythmReactorMarkup = readFileSync(
    resolve(appRoot, 'src/pages/rhythm-reactor/index.astro'),
    'utf-8'
)
const rhythmReactorIslandMarkup = readFileSync(
    resolve(appRoot, 'src/components/islands/games/RhythmReactorScreen.tsx'),
    'utf-8'
)

describe('Signal Switch standard-shell route and island', () => {
    it('keeps the thin route with the island import and no root script', () => {
        expect(signalSwitchMarkup).toContain(
            "import SignalSwitchScreen from '@/components/islands/games/SignalSwitchScreen'"
        )
        expect(signalSwitchMarkup).toContain('client:load')
        expect(signalSwitchMarkup).toContain('rewardModal')
        expect(signalSwitchMarkup).toContain('GameBar')
        expect(signalSwitchMarkup).not.toMatch(/<script[^>]*>/)
        // No legacy breadcrumb prop and no page-scoped gate-button CSS.
        expect(signalSwitchMarkup).not.toContain('navigation=')
        expect(signalSwitchMarkup).not.toContain('gate-button')
    })

    it('renders the standard shell with the always-visible gate dock and no legacy chrome', () => {
        const source = signalSwitchIslandMarkup
        // Migrated island (HPA-1292): shell-rendered board host, HUD ids
        // and the inline dock; the bespoke gate-controls card and its
        // page-scoped CSS are gone.
        expect(source).toContain('StandardGameShell')
        expect(source).toContain('boardAspect={20 / 9}')
        expect(source).toContain('boardMaxPx={800}')
        expect(source).toContain('hintLast')
        expect(source).not.toContain('std-dock-touch-only')
        // The bespoke lane-gate markers render from the four-entry rule
        // constant; the RTL test counts the rendered buttons, the e2e
        // asserts the runtime selector structure.
        expect(source).toContain('data-signal-lane={index}')
        expect(source).not.toContain('id="gate-controls"')
        expect(source).not.toContain('id="signal-switch-speed"')
        expect(source).not.toContain('id="signal-switch-lanes"')
        expect(source).not.toContain('id="signal-switch-safe-passes"')
        expect(source).not.toContain('id="reset-btn"')
        // The board host id rides the shell's boardId prop; the board-slot
        // ids are JSX attributes.
        expect(source).toContain('boardId="signal-switch-container"')
        for (const id of ['signal-switch-canvas', 'signal-switch-status']) {
            expect(source).toContain(`id="${id}"`)
        }
        // HUD ids ride the ShellHudItem id prop (`id: '...'` in source).
        for (const id of [
            'signal-switch-score',
            'signal-switch-time',
            'signal-switch-integrity',
            'signal-switch-combo',
        ]) {
            expect(source).toContain(`'${id}'`)
        }
        expect(source).not.toContain('id="end-btn"')
    })
})

describe('Rhythm Reactor standard-shell route and island', () => {
    it('keeps the thin route with the island import and no root script', () => {
        expect(rhythmReactorMarkup).toContain(
            "import RhythmReactorScreen from '@/components/islands/games/RhythmReactorScreen'"
        )
        expect(rhythmReactorMarkup).toContain('client:load')
        expect(rhythmReactorMarkup).toContain('rewardModal')
        expect(rhythmReactorMarkup).toContain('GameBar')
        expect(rhythmReactorMarkup).not.toMatch(/<script[^>]*>/)
        // No legacy breadcrumb prop and no page-scoped lane-button CSS.
        expect(rhythmReactorMarkup).not.toContain('navigation=')
        expect(rhythmReactorMarkup).not.toContain('rhythm-lane-button')
    })

    it('renders the standard shell with the always-visible lane dock and no legacy chrome', () => {
        const source = rhythmReactorIslandMarkup
        // Migrated island (HPA-1292): shell-rendered board host, HUD ids
        // and the inline dock; the bespoke lane-controls card and its
        // page-scoped CSS are gone.
        expect(source).toContain('StandardGameShell')
        expect(source).toContain('boardAspect={40 / 21}')
        expect(source).toContain('boardMaxPx={800}')
        expect(source).toContain('hintLast')
        expect(source).not.toContain('std-dock-touch-only')
        // The lane markers render from the four-entry key list; the RTL
        // test counts the rendered buttons, the e2e asserts the runtime
        // selector structure (Signal Switch precedent).
        expect(source).toContain('data-rhythm-lane={index}')
        expect(source).not.toContain('id="rhythm-reactor-controls"')
        expect(source).not.toContain('id="rhythm-reactor-hits"')
        expect(source).toContain('id="rhythm-reactor-judgment"')
        expect(source).not.toContain('id="reset-btn"')
        // The board host id rides the shell's boardId prop; the board-slot
        // ids are JSX attributes.
        expect(source).toContain('boardId="rhythm-reactor-container"')
        for (const id of ['rhythm-reactor-canvas', 'rhythm-reactor-status']) {
            expect(source).toContain(`id="${id}"`)
        }
        // HUD ids ride the ShellHudItem id prop (`id: '...'` in source).
        for (const id of [
            'rhythm-reactor-score',
            'rhythm-reactor-time',
            'rhythm-reactor-combo',
            'rhythm-reactor-stability',
        ]) {
            expect(source).toContain(`'${id}'`)
        }
        expect(source).not.toContain('id="end-btn"')
    })
})

describe('Potion Sorter island markup', () => {
    it('keeps the shell route thin with the tube board CSS and no root script', () => {
        expect(potionSorterRouteMarkup).toContain(
            "import PotionSorterScreen from '@/components/islands/games/PotionSorterScreen'"
        )
        expect(potionSorterRouteMarkup).toContain('client:load')
        expect(potionSorterRouteMarkup).toContain('signedIn={Boolean(user)}')
        expect(potionSorterRouteMarkup).toContain('<GameBar />')
        expect(potionSorterRouteMarkup).not.toMatch(/<script[^>]*>/)
        // Board CSS stays on the route (island-rendered DOM); the retired
        // difficulty/undo chrome styles are gone with the chrome.
        expect(potionSorterRouteMarkup).toContain('.potion-tube')
        expect(potionSorterRouteMarkup).toContain('.potion-layer[data-liquid')
        expect(potionSorterRouteMarkup).not.toContain(
            '.potion-sorter-difficulty'
        )
        expect(potionSorterRouteMarkup).not.toContain('#undo-btn')
    })

    it('keeps the shell HUD, board, and status ids and drops the legacy ids', () => {
        expect(potionSorterIslandMarkup).toContain(
            'boardId="potion-sorter-container"'
        )
        expect(potionSorterIslandMarkup).toContain('id="potion-sorter-board"')
        expect(potionSorterIslandMarkup).toContain('id="potion-sorter-status"')
        for (const id of [
            'potion-sorter-score',
            'potion-sorter-time',
            'potion-sorter-moves',
            'potion-sorter-undos',
        ]) {
            expect(potionSorterIslandMarkup).toContain(`'${id}'`)
        }
        // Dock Undo (always visible, passthrough, dead-end attribute) and
        // the direct game calls replace the legacy chrome ids.
        expect(potionSorterIslandMarkup).toContain('data-game-key-passthrough')
        expect(potionSorterIslandMarkup).toContain('data-dead-end=')
        expect(potionSorterIslandMarkup).toContain('game.undo()')
        expect(potionSorterIslandMarkup).toContain('game.newGame(difficulty)')
        expect(potionSorterIslandMarkup).not.toContain('id="undo-btn"')
        for (const id of ['easy-btn', 'medium-btn', 'hard-btn']) {
            expect(potionSorterIslandMarkup).not.toContain(`id="${id}"`)
        }
        expect(potionSorterIslandMarkup).not.toContain('id="end-btn"')
        expect(potionSorterIslandMarkup).toContain('boardFit="auto"')
    })
})

describe('Sudoku island markup', () => {
    it('keeps the thin shell route with GameBar, rewardModal and signedIn', () => {
        expect(sudokuRouteMarkup).toContain(
            "import SudokuScreen from '@/components/islands/games/SudokuScreen'"
        )
        expect(sudokuRouteMarkup).toContain('client:load')
        expect(sudokuRouteMarkup).toContain('signedIn={Boolean(user)}')
        expect(sudokuRouteMarkup).toContain('<GameBar />')
        expect(sudokuRouteMarkup).toContain('rewardModal')
        // The legacy breadcrumb navigation and page-scoped board styles
        // are gone with the chrome.
        expect(sudokuRouteMarkup).not.toContain('navigation=')
        expect(sudokuRouteMarkup).not.toMatch(/<style[^>]*>/)
        expect(sudokuRouteMarkup).not.toMatch(/<script[^>]*>/)
    })

    it('keeps the fluid square board, the difficulty segments and the touch-only pad, no fixed 450px or legacy chrome', () => {
        expect(sudokuIslandMarkup).toContain('boardId="sudoku-container"')
        // The square host owns the size: natural aspect 1 capped at the
        // legacy 450px — no hardcoded island container remains.
        expect(sudokuIslandMarkup).toContain('boardAspect={1}')
        expect(sudokuIslandMarkup).toContain('boardMaxPx={450}')
        expect(sudokuIslandMarkup).not.toContain('width: 450')
        expect(sudokuIslandMarkup).not.toContain('height: 450')
        expect(sudokuIslandMarkup).toContain('std-dock-touch-only')
        expect(sudokuIslandMarkup).toContain('placeNumber')
        expect(sudokuIslandMarkup).toContain('clearSelectedCell')
        expect(sudokuIslandMarkup).toContain('game.newGame(difficulty)')
        // Elapsed clock only — no countdown timer fraction.
        expect(sudokuIslandMarkup).not.toContain('timerFraction')
        for (const id of [
            'easy-btn',
            'medium-btn',
            'hard-btn',
            'difficulty',
            'game-time',
            'game-over-overlay',
            'end-btn',
            'reset-btn',
        ]) {
            expect(sudokuIslandMarkup).not.toContain(`id="${id}"`)
        }
    })
})
