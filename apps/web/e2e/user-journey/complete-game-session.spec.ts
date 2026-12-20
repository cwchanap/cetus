import { test, expect } from '@playwright/test'
import { HomePage } from '../pages/HomePage'
import { GameShellPage } from '../pages/GameShellPage'

test.describe('Complete Game Session User Journey', () => {
    test('should complete a full gaming session from homepage to multiple games', async ({
        page,
    }) => {
        const homePage = new HomePage(page)
        // Both legs are standard-shell routes: one page object per leg;
        // game-specific reads (Tetris canvas, Quick Math problem input)
        // stay inline against their stable ids.
        const tetris = new GameShellPage(page, {
            path: '/tetris',
            boardId: 'tetris-board',
        })
        const quickMath = new GameShellPage(page, { path: '/quick-math' })

        // Start from homepage
        await homePage.goto()
        await expect(homePage.catalogSection).toBeVisible()

        // Navigate to Tetris game
        await homePage.goToTetris()
        await expect(page).toHaveURL('/tetris')
        await expect(tetris.title).toBeVisible()

        // Wait for game canvas to be fully rendered (indicates PixiJS is ready)
        await expect(page.locator('#tetris-container canvas')).toBeVisible({
            timeout: 10000,
        })

        // Play Tetris briefly. The standard shell gates the dive behind the
        // mandatory Start sheet; starting closes the sheet and enables pause.
        await tetris.start()
        await tetris.expectNoSheet()
        await expect(
            tetris.tools.getByRole('button', { name: 'Pause', exact: true })
        ).toBeEnabled()

        // Test pause/resume functionality
        await tetris.openPause()
        await tetris.resume()

        // Restart returns to the Start sheet without autoplay
        await tetris.openPause()
        await tetris.restart()
        await tetris.start()
        await tetris.expectNoSheet()

        // Navigate back to homepage via the GameBar wordmark
        await page.getByRole('link', { name: 'C CETUS' }).click()
        await expect(page).toHaveURL('/')
        await expect(homePage.catalogSection).toBeVisible()

        // Navigate to Quick Math game
        await homePage.goToQuickMath()
        await expect(page).toHaveURL('/quick-math')
        await expect(quickMath.title).toHaveText('Quick Math')

        // Play Quick Math game: the standard shell gates the run behind the
        // mandatory Start sheet; the End run title-row tool ends it into
        // the uniform Results sheet.
        // Quick Math focuses the answer input on Start, not the board host.
        await quickMath.start(false)
        // The closed dialog stays mounted — wait for the actual close so the
        // board (and its answer input) is interactive again.
        await quickMath.expectNoSheet()
        const endRun = quickMath.tools.getByRole('button', { name: 'End run' })
        await expect(endRun).toBeVisible()
        const answerInput = page.getByRole('textbox', { name: 'Enter answer' })
        await expect(answerInput).toBeEnabled()
        await expect(page.locator('#question')).toContainText(
            /\d+\s*[+-]\s*\d+/
        )

        // Solve one math problem (the regex above guarantees a +/- form)
        const problem = await page.locator('#question').textContent()
        if (!problem) {
            throw new Error('No problem text found')
        }
        const op = problem.includes('+') ? '+' : '-'
        const [a, b] = problem.split(op).map(n => parseInt(n.trim()))
        const correctAnswer = op === '+' ? a + b : a - b
        await answerInput.fill(correctAnswer.toString())
        await answerInput.press('Enter')

        // Verify score increased
        await expect(page.locator('#quick-math-score')).toHaveText('20')

        // End Quick Math game → the uniform Results sheet (mandatory), whose
        // All games link is the catalog escape from behind the modal.
        await endRun.click()
        await expect(quickMath.sheet).toBeVisible()
        await expect(quickMath.sheet).toHaveAttribute('data-sheet', 'results')
        await quickMath.sheet.getByRole('link', { name: 'All games' }).click()
        await expect(page).toHaveURL(/#catalog$/)
        await expect(homePage.catalogSection).toBeVisible()
    })
})
