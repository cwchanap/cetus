import { expect, type Page, type Locator } from '@playwright/test'

export class GamePage {
    readonly page: Page
    readonly navigation: Locator
    readonly logo: Locator
    readonly homeLink: Locator
    readonly loginButton: Locator

    constructor(page: Page) {
        this.page = page
        this.navigation = page.locator('nav')
        this.logo = page.getByRole('link', { name: 'C CETUS' })
        this.homeLink = page.getByRole('link', { name: 'Home' })
        this.loginButton = page.getByRole('button', { name: 'Login' })
    }

    async navigateToHome() {
        await this.homeLink.click()
    }

    async navigateToHomeViaLogo() {
        await this.logo.click()
    }

    async navigateToLogin() {
        await this.loginButton.click()
    }
}

export class TetrisPage extends GamePage {
    // Standard-shell route: the Start sheet carries the heading and gates
    // the run behind #start-btn; sheets share one dialog and the GameBar
    // wordmark links home.
    readonly gameTitle: Locator
    readonly fieldSheet: Locator
    readonly pausePanel: Locator
    readonly startButton: Locator
    readonly pauseButton: Locator
    readonly resumeButton: Locator
    readonly endGameButton: Locator
    readonly resetButton: Locator

    constructor(page: Page) {
        super(page)
        this.gameTitle = page.locator('.std-title')
        this.fieldSheet = page.locator('dialog[data-game-sheet]')
        this.pausePanel = page.locator(
            'dialog[data-game-sheet][data-sheet="pause"]'
        )
        this.startButton = page.locator('#start-btn')
        this.pauseButton = page.locator('#pause-btn')
        this.resumeButton = page.getByRole('button', {
            name: 'Resume',
            exact: true,
        })
        this.endGameButton = page.getByRole('button', {
            name: 'End Game',
            exact: true,
        })
        this.resetButton = page.getByRole('button', {
            name: 'Restart',
            exact: true,
        })
    }

    async goto() {
        await this.page.goto('/tetris')
    }

    async startGame() {
        await this.startButton.click()
    }

    async pauseGame() {
        await this.pauseButton.click()
    }

    async resumeGame() {
        await this.resumeButton.click()
    }

    async endGame() {
        await this.endGameButton.click()
    }

    async resetGame() {
        await this.resetButton.click()
    }

    async navigateToHome() {
        await this.logo.click()
    }
}

export class QuickMathPage extends GamePage {
    readonly gameTitle: Locator
    readonly scoreDisplay: Locator
    readonly answerInput: Locator
    readonly submitButton: Locator
    readonly startSheet: Locator
    readonly startGameButton: Locator
    readonly endRunButton: Locator
    readonly resultsSheet: Locator
    readonly problemDisplay: Locator

    constructor(page: Page) {
        super(page)
        // Standard-shell route (HPA-1292): the shell title row carries the
        // heading; the Start sheet gates the run and the legacy manual stop
        // survives as the End run title-row tool.
        this.gameTitle = page.locator('h1.std-title')
        this.scoreDisplay = page.locator('#quick-math-score')
        this.answerInput = page.getByRole('textbox', { name: 'Enter answer' })
        this.submitButton = page.getByRole('button', { name: 'Submit Answer' })
        this.startSheet = page.locator(
            'dialog[data-game-sheet][data-sheet="start"]'
        )
        this.startGameButton = this.startSheet.getByRole('button', {
            name: 'Start',
        })
        this.endRunButton = page.getByRole('button', { name: 'End run' })
        this.resultsSheet = page.locator(
            'dialog[data-game-sheet][data-sheet="results"]'
        )
        this.problemDisplay = page.locator('#question')
    }

    async goto() {
        await this.page.goto('/quick-math')
    }

    async startGame() {
        await expect(this.startGameButton).toBeEnabled({ timeout: 10000 })
        await this.startGameButton.click()
    }

    async endGame() {
        await this.endRunButton.click()
    }

    async submitAnswer(answer: string) {
        await this.answerInput.fill(answer)
        await this.answerInput.press('Enter')
    }

    async getProblemText(): Promise<string | null> {
        return await this.problemDisplay.textContent()
    }

    async calculateCorrectAnswer(): Promise<number> {
        const problemText = await this.getProblemText()
        if (!problemText) {
            throw new Error('No problem text found')
        }

        if (problemText.includes('+')) {
            const [a, b] = problemText.split('+').map(n => parseInt(n.trim()))
            return a + b
        } else if (problemText.includes('-')) {
            const [a, b] = problemText.split('-').map(n => parseInt(n.trim()))
            return a - b
        } else {
            throw new Error('Invalid problem format')
        }
    }
}
