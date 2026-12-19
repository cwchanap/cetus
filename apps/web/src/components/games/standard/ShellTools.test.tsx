import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { ShellTools } from './ShellTools'

describe('ShellTools', () => {
  it('marks every icon button as game-key passthrough so a focused tool never swallows game keys', () => {
    render(
      <ShellTools
        onHelp={() => {}}
        onRecords={() => {}}
        running
        pausable
        onPause={() => {}}
      />
    )
    for (const name of ['How to play', 'Records', 'Pause']) {
      expect(screen.getByRole('button', { name })).toHaveAttribute(
        'data-game-key-passthrough',
        ''
      )
    }
  })
})
