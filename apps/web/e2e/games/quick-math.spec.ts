import { test, expect } from '@playwright/test'

test.describe('Quick Math', () => {
    test.beforeEach(async ({ page }) => {
        await page.goto('/quick-math')
    })

    test('plays: solves a problem, increments score, ends game', async ({
        page,
    }) => {
        // The standard shell gates the run behind the mandatory Start sheet
        // (HPA-1293); the board trio keeps its frozen ids.
        const startSheet = page.locator(
            'dialog[data-game-sheet][data-sheet="start"]'
        )
        await expect(startSheet).toBeVisible()
        const answerInput = page.getByRole('textbox', { name: 'Enter answer' })
        await expect(answerInput).toBeDisabled()
        await expect(page.locator('#quick-math-score')).toHaveText('0')

        // Start the game → sheet closes, input enabled, problem shown
        const start = startSheet.getByRole('button', { name: 'Start' })
        await expect(start).toBeEnabled({ timeout: 10000 })
        await start.click()
        // The closed dialog stays mounted — wait for the actual close so the
        // board is interactive again (Snake play-coverage precedent).
        await expect(page.locator('dialog[data-game-sheet]')).not.toBeVisible()
        await expect(answerInput).toBeEnabled()
        const problem = page.locator('#question')
        await expect(problem).toContainText(/\d+\s*[+-]\s*\d+/)

        // Focus preservation (HPA-1292 fix): the answer input is focused
        // as soon as the Start sheet closes — type the answer WITHOUT
        // clicking the input; the keystrokes must land in it.
        await expect(answerInput).toBeFocused()

        // Compute and submit the correct answer
        const problemText = (await problem.textContent()) ?? ''
        const op = problemText.includes('+') ? '+' : '-'
        const [a, b] = problemText.split(op).map(n => parseInt(n.trim(), 10))
        const answer = op === '+' ? a + b : a - b

        await page.keyboard.type(answer.toString())
        await page.keyboard.press('Enter')

        // Score increments by 20 per correct answer; the HUD counters follow
        await expect(page.locator('#quick-math-score')).toHaveText('20')
        await expect(page.locator('#quick-math-correct')).toHaveText('1')

        // The legacy manual stop survives as the End run title-row tool
        await page.getByRole('button', { name: 'End run' }).click()
        const results = page.locator(
            'dialog[data-game-sheet][data-sheet="results"]'
        )
        await expect(results).toBeVisible()
        await expect(
            results.getByRole('heading', { name: "TIME'S UP!" })
        ).toBeVisible()
        await expect(answerInput).toBeDisabled()
    })

    test('rejects wrong answer without incrementing score', async ({
        page,
    }) => {
        const startSheet = page.locator(
            'dialog[data-game-sheet][data-sheet="start"]'
        )
        const start = startSheet.getByRole('button', { name: 'Start' })
        await expect(start).toBeEnabled({ timeout: 10000 })
        await start.click()
        await expect(page.locator('dialog[data-game-sheet]')).not.toBeVisible()

        const answerInput = page.getByRole('textbox', { name: 'Enter answer' })
        await expect(page.locator('#question')).toBeVisible()

        await answerInput.fill('99999')
        await answerInput.press('Enter')

        await expect(page.locator('#quick-math-score')).toHaveText('0')
        await expect(page.locator('#quick-math-questions')).toHaveText('1')
        await expect(page.locator('#quick-math-correct')).toHaveText('0')
    })
})
