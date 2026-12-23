// Sudoku game initialization using BaseGame framework
import {
    SudokuGame,
    DEFAULT_SUDOKU_CONFIG,
} from '@cetus/games/sudoku/SudokuGame'
import { SudokuRenderer, createSudokuRendererConfig } from './SudokuRenderer'
import type {
    SudokuConfig,
    SudokuState,
} from '@cetus/games/sudoku/frameworkTypes'
import type { BaseGameCallbacks, BaseGameState } from '@cetus/games/core/types'
import { handleGameError } from '@cetus/games/core/errors'

import { forwardBaseGameResults } from '@/lib/games/core/notificationForwarder'
import { submitScore } from '@/lib/services/scoreService'
import { isGameKeyBlocked } from '@/lib/keyboard'

export interface SudokuInitResult {
    game: SudokuGame
    renderer: SudokuRenderer
    cleanup: () => void
    restart: () => void
    getState: () => ReturnType<SudokuGame['getState']>
    endGame: () => Promise<void>
}

export async function initSudokuGameFramework(
    // The island-owned board host (#sudoku-container); the renderer mounts
    // the 81-cell grid into it (HPA-393).
    _container: HTMLElement
): Promise<SudokuInitResult | undefined> {
    const config: SudokuConfig = {
        ...DEFAULT_SUDOKU_CONFIG,
        submitScore,
    }
    const renderer = new SudokuRenderer(createSudokuRendererConfig())

    try {
        await renderer.initialize()
    } catch (error) {
        handleGameError(
            error instanceof Error ? error : new Error(String(error)),
            'Sudoku'
        )
        renderer.destroy()
        return undefined
    }

    // React owns the HUD/sheets (HPA-1292): the only callback left re-renders
    // the board — the elapsed clock and difficulty ride the projected state.
    const callbacks: BaseGameCallbacks = {
        onStateChange: (state: BaseGameState) => {
            renderer.render(state as SudokuState)
        },
    }

    // Create game instance
    const game = new SudokuGame(config, callbacks)

    // Wire cell clicks into game logic
    renderer.setCellClickCallback((row, col) => {
        game.selectCell(row, col)
    })

    // One shared 'end' listener forwarding structured results to the global
    // toasts (HPA-393); replaces the former per-game toast bridge.
    const removeForwarder = forwardBaseGameResults(game)

    // Set up controls
    const cleanupKeyboardControls = setupKeyboardControls(game)
    const cleanupUnloadWarning = setupUnloadWarning(game)

    // Initial render
    renderer.render(game.getState())

    return {
        game,
        renderer,
        cleanup: () => {
            cleanupKeyboardControls()
            cleanupUnloadWarning()
            removeForwarder()
            renderer.destroy()
            game.destroy()
        },
        restart: () => game.newGame(),
        getState: () => game.getState(),
        endGame: () => game.end(),
    }
}

// --- UI helper functions ---

function togglePause(game: SudokuGame): void {
    const state = game.getState()
    if (state.isPaused) {
        game.resume()
    } else {
        game.pause()
    }
}

// --- Setup functions ---

function setupKeyboardControls(game: SudokuGame): () => void {
    const keydownHandler = (e: KeyboardEvent) => {
        // Any open dialog (sheet or reward) owns the keyboard: number
        // placement, arrow navigation, erase and P-resume must never act
        // beneath it. This listener holds no keys, so no release cleanup
        // needs to survive the guard.
        if (isGameKeyBlocked(e)) {
            return
        }
        const state = game.getState()
        if (!state.gameStarted || state.isGameOver) {
            return
        }

        // Handle pause regardless of other state
        if (e.key === 'p' || e.key === 'P') {
            e.preventDefault()
            togglePause(game)
            return
        }

        if (state.isPaused) {
            return
        }

        // Number keys (1-9)
        if (e.key >= '1' && e.key <= '9') {
            game.placeNumber(parseInt(e.key, 10))
            return
        }

        // Delete/Backspace to clear
        if (e.key === 'Delete' || e.key === 'Backspace') {
            game.clearSelectedCell()
            return
        }

        // Arrow key navigation
        if (state.grid.selectedCell) {
            const { row, col } = state.grid.selectedCell
            let newRow = row
            let newCol = col

            switch (e.key) {
                case 'ArrowUp':
                    e.preventDefault()
                    newRow = Math.max(0, row - 1)
                    break
                case 'ArrowDown':
                    e.preventDefault()
                    newRow = Math.min(8, row + 1)
                    break
                case 'ArrowLeft':
                    e.preventDefault()
                    newCol = Math.max(0, col - 1)
                    break
                case 'ArrowRight':
                    e.preventDefault()
                    newCol = Math.min(8, col + 1)
                    break
                default:
                    return
            }

            if (newRow !== row || newCol !== col) {
                game.selectCell(newRow, newCol)
            }
        }
    }

    document.addEventListener('keydown', keydownHandler)

    return () => {
        document.removeEventListener('keydown', keydownHandler)
    }
}

function setupUnloadWarning(game: SudokuGame): () => void {
    const beforeUnloadHandler = (e: BeforeUnloadEvent) => {
        const state = game.getState()
        if (state.gameStarted && !state.isGameOver && !state.isPaused) {
            e.preventDefault()
            const message =
                'You have a game in progress. Are you sure you want to leave?'
            e.returnValue = message
            return message
        }
    }

    window.addEventListener('beforeunload', beforeUnloadHandler)

    return () => {
        window.removeEventListener('beforeunload', beforeUnloadHandler)
    }
}
