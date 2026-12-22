import { DOMRenderer } from '@/lib/games/renderers/DOMRenderer'
import type { RendererConfig } from '@/lib/games/renderers/types'
import type { QuickMathState, MathQuestion } from '@cetus/games/quick-math/game'

export interface QuickMathRendererConfig extends RendererConfig {
    questionContainer: string
    answerInput: string
    submitButton: string
}

export class QuickMathRenderer extends DOMRenderer {
    protected config: QuickMathRendererConfig
    private questionElement: HTMLElement | null = null
    private answerInput: HTMLInputElement | null = null
    private submitButton: HTMLButtonElement | null = null

    constructor(config: QuickMathRendererConfig) {
        super(config)
        this.config = config
    }

    async initialize(): Promise<void> {
        await super.initialize()

        // Find Quick Math specific elements
        this.questionElement = document.querySelector(
            this.config.questionContainer
        )
        this.answerInput = document.querySelector(
            this.config.answerInput
        ) as HTMLInputElement
        this.submitButton = document.querySelector(
            this.config.submitButton
        ) as HTMLButtonElement

        if (!this.questionElement || !this.answerInput || !this.submitButton) {
            throw new Error('Required Quick Math DOM elements not found')
        }

        // Set up answer input events
        this.setupInputEvents()
    }

    private setupInputEvents(): void {
        if (!this.answerInput) {
            return
        }

        // Clear input on focus
        this.answerInput.addEventListener('focus', () => {
            if (this.answerInput) {
                this.answerInput.value = ''
                this.resetInputStyling()
            }
        })

        // Submit on Enter key
        this.answerInput.addEventListener('keypress', e => {
            if (
                e.key === 'Enter' &&
                this.submitButton &&
                !this.submitButton.disabled
            ) {
                this.submitButton.click()
            }
        })
    }

    public renderQuestion(question: MathQuestion): void {
        if (!this.questionElement) {
            return
        }

        this.questionElement.textContent = question.question

        // Enable and focus answer input
        if (this.answerInput) {
            this.answerInput.disabled = false
            this.answerInput.value = ''
            this.answerInput.focus()
            this.resetInputStyling()
        }

        // Enable submit button
        if (this.submitButton) {
            this.submitButton.disabled = false
        }
    }

    public renderGameState(state: QuickMathState): void {
        // The in-board counter strip is gone (HPA-1292): the shell HUD owns
        // Questions/Correct/Score. Only the input state stays renderer-driven.
        if (this.answerInput) {
            this.answerInput.disabled = !state.isActive
        }
        if (this.submitButton) {
            this.submitButton.disabled = !state.isActive
        }
    }

    public showAnswerFeedback(correct: boolean): void {
        if (!this.answerInput) {
            return
        }

        // Remove existing feedback classes
        this.resetInputStyling()

        // Add feedback styling
        if (correct) {
            this.answerInput.classList.add('border-green-400', 'border-2')
        } else {
            this.answerInput.classList.add('border-red-400', 'border-2')
        }

        // Reset after short delay
        setTimeout(() => {
            this.resetInputStyling()
        }, 500)
    }

    private resetInputStyling(): void {
        if (!this.answerInput) {
            return
        }

        this.answerInput.classList.remove(
            'border-green-400',
            'border-red-400',
            'border-2'
        )
    }

    public getAnswerValue(): string {
        return this.answerInput?.value.trim() || ''
    }

    public clearAnswer(): void {
        if (this.answerInput) {
            this.answerInput.value = ''
        }
    }

    public getSubmitButton(): HTMLButtonElement | null {
        return this.submitButton
    }

    // Required DOMRenderer methods
    render(): void {
        // Basic rendering is handled by specific render methods above
    }

    clear(): void {
        if (this.questionElement) {
            this.questionElement.textContent = 'Ready?'
        }
        if (this.answerInput) {
            this.answerInput.value = ''
            this.answerInput.disabled = true
        }
        if (this.submitButton) {
            this.submitButton.disabled = true
        }
        this.resetInputStyling()
    }

    cleanup(): void {
        // Remove event listeners if needed
        this.clear()
    }
}
