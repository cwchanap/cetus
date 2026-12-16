import { GameID } from '@cetus/shared/games'
import type {
    BaseGameCallbacks,
    BaseGameState,
    BaseGameStats,
} from '@cetus/games/core/types'
import { BejeweledGame } from '@cetus/games/bejeweled/game'
import {
    DEFAULT_BEJEWELED_CONFIG,
    type BejeweledConfig,
    type BejeweledState,
} from '@cetus/games/bejeweled/types'
import { findLegalSwap } from '@cetus/games/bejeweled/utils'
import { isGameKeyBlocked } from '@/lib/keyboard'
import { forwardBaseGameResults } from '@/lib/games/core/notificationForwarder'
import { submitScore } from '@/lib/services/scoreService'
import { BejeweledRenderer, type BejeweledRendererConfig } from './renderer'

const DEFAULT_RENDERER_CONFIG: BejeweledRendererConfig = {
    type: 'canvas',
    container: '#bejeweled-container',
    responsive: true,
    backgroundColor: 0x070b16,
    antialias: true,
    gridPadding: 12,
    cellPadding: 6,
}

export interface BejeweledInitResult {
    game: BejeweledGame
    renderer: BejeweledRenderer
    cleanup: () => void
    hint: () => void
    setPreferences: (
        pace: 'swift' | 'measured',
        glyphs: boolean,
        reducedMotion: boolean
    ) => void
    setSound: (enabled: boolean) => void
    endGame: () => Promise<void>
}

export async function initBejeweledGame(
    customConfig?: Partial<BejeweledConfig>,
    customCallbacks?: BaseGameCallbacks,
    customRendererConfig?: Partial<BejeweledRendererConfig>
): Promise<BejeweledInitResult> {
    const config: BejeweledConfig = {
        ...DEFAULT_BEJEWELED_CONFIG,
        ...customConfig,
        submitScore: customConfig?.submitScore ?? submitScore,
    }
    const rendererConfig: BejeweledRendererConfig = {
        ...DEFAULT_RENDERER_CONFIG,
        ...customRendererConfig,
    }

    const renderer = new BejeweledRenderer(rendererConfig)

    let sound = true
    let audio: AudioContext | undefined
    let game: BejeweledGame | undefined
    let removeForwarder: (() => void) | undefined
    let cleanupKeyboardControls: (() => void) | undefined
    let cleaned = false

    const cleanup = (): void => {
        if (cleaned) {
            return
        }
        cleaned = true
        // Every step runs even if an earlier one throws, so one failed
        // disposal cannot leak the remaining listener, game or audio.
        let firstError: unknown
        const runStep = (step?: () => void): void => {
            if (!step) {
                return
            }
            try {
                step()
            } catch (error) {
                firstError ??= error
            }
        }
        runStep(cleanupKeyboardControls)
        runStep(removeForwarder)
        runStep(() => renderer.cleanup())
        runStep(() => game?.destroy())
        runStep(() => {
            const current = audio
            audio = undefined
            void current?.close()
        })
        if (firstError !== undefined) {
            throw firstError
        }
    }

    try {
        await renderer.initialize()

        const setNotice = (message: string): void => {
            const notice = document.getElementById('board-notice')
            if (notice) {
                notice.textContent = message
            }
        }

        const blip = (): void => {
            if (!sound) {
                return
            }
            try {
                audio ??= new AudioContext()
                void audio.resume().catch(() => {})
                const oscillator = audio.createOscillator()
                const gain = audio.createGain()
                oscillator.type = 'triangle'
                oscillator.frequency.value = 540
                gain.gain.setValueAtTime(0.035, audio.currentTime)
                gain.gain.exponentialRampToValueAtTime(
                    0.0001,
                    audio.currentTime + 0.14
                )
                oscillator.connect(gain)
                gain.connect(audio.destination)
                oscillator.start()
                oscillator.stop(audio.currentTime + 0.14)
            } catch {
                /* Audio may be unavailable in the browser. */
            }
        }

        // Enhanced callbacks keep board wiring and accessibility announcements;
        // React owns the HUD, sheets and controls (no chrome DOM writes here).
        const enhancedCallbacks: BaseGameCallbacks = {
            ...customCallbacks,
            onStateChange: (state: BaseGameState) => {
                renderer.render(state)
                const s = state as BejeweledState
                setNotice(
                    s.isAnimating
                        ? 'Chain in motion'
                        : 'Drag a gem onto its neighbour'
                )
                customCallbacks?.onStateChange?.(state)
            },
            onScoreUpdate: (score: number) => {
                if (score > 0) {
                    blip()
                }
                customCallbacks?.onScoreUpdate?.(score)
            },
            onTimeUpdate: (time: number) => {
                customCallbacks?.onTimeUpdate?.(time)
            },
            onStart: () => {
                renderer.cancelAnimations()
                setNotice('Drag a gem onto its neighbour')
                customCallbacks?.onStart?.()
            },
            onPause: () => {
                renderer.setPaused(true)
                customCallbacks?.onPause?.()
            },
            onResume: () => {
                renderer.setPaused(false)
                customCallbacks?.onResume?.()
            },
            onEnd: (finalScore: number, stats: BaseGameStats) => {
                renderer.cancelAnimations()
                customCallbacks?.onEnd?.(finalScore, stats)
            },
        }

        const createdGame = new BejeweledGame(
            GameID.BEJEWELED,
            config,
            enhancedCallbacks
        )
        game = createdGame
        // Bridge animations: renderer implements BejeweledAnimator
        createdGame.setAnimator(renderer)

        // Wire renderer input to game action
        renderer.setCellClickCallback((row, col) => {
            createdGame.clickCell(row, col)
        })

        // One shared 'end' listener forwards structured results to the global
        // toasts (the AppNotifications bridge).
        removeForwarder = forwardBaseGameResults(createdGame)

        const hint = (): void => {
            const state = createdGame.getState()
            if (!state.isActive || state.isPaused || state.isAnimating) {
                return
            }
            if (state.selected) {
                createdGame.clickCell(state.selected.row, state.selected.col)
            }
            const move = findLegalSwap(state.grid, config.minMatch)
            renderer.showHint(move ?? [])
            setNotice(
                move
                    ? `Swap row ${move[0].row + 1}, column ${move[0].col + 1} with row ${move[1].row + 1}, column ${move[1].col + 1}`
                    : 'No legal swaps — pause to start a fresh dive'
            )
        }

        cleanupKeyboardControls = setupKeyboardControls(
            createdGame,
            renderer,
            hint,
            setNotice
        )

        // Initial render
        renderer.render(createdGame.getState())

        return {
            game: createdGame,
            renderer,
            cleanup,
            hint,
            setPreferences: (pace, glyphs, reducedMotion) => {
                renderer.setPreferences(pace, glyphs, reducedMotion)
            },
            setSound: enabled => {
                sound = enabled
            },
            endGame: () => createdGame.end(),
        }
    } catch (error) {
        try {
            cleanup()
        } catch {
            // Preserve the original initialization failure.
        }
        throw error
    }
}

function setupKeyboardControls(
    game: BejeweledGame,
    renderer: BejeweledRenderer,
    hint: () => void,
    setNotice: (text: string) => void
): () => void {
    const keydownHandler = (e: KeyboardEvent): void => {
        // Any open dialog (sheet or reward), editable targets, control
        // descendants and already-handled keys own the keyboard.
        if (isGameKeyBlocked(e)) {
            return
        }
        if ((e.key === 'p' || e.key === 'P') && !e.repeat) {
            const state = game.getState()
            if (!state.isActive || state.isGameOver) {
                return
            }
            e.preventDefault()
            if (state.isPaused) {
                game.resume()
            } else {
                game.pause()
            }
            return
        }
        if (e.key.toLowerCase() === 'h') {
            e.preventDefault()
            hint()
            return
        }
        const delta = {
            ArrowUp: [-1, 0],
            ArrowDown: [1, 0],
            ArrowLeft: [0, -1],
            ArrowRight: [0, 1],
        }[e.key]
        if (delta) {
            e.preventDefault()
            const announcement = renderer.moveCursor(delta[0], delta[1])
            if (announcement) {
                setNotice(announcement)
            }
        } else if (e.key === 'Enter' || e.code === 'Space') {
            e.preventDefault()
            renderer.selectCursor()
        }
    }

    document.addEventListener('keydown', keydownHandler)

    return () => {
        document.removeEventListener('keydown', keydownHandler)
    }
}
