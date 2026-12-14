import { describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { render } from '@testing-library/react'
import { UserDropdown } from './user-dropdown'

describe('UserDropdown', () => {
  it('renders the compact trigger as a solid accent chip with dark initials (P3)', () => {
    const { getByRole } = render(
      <UserDropdown
        user={{ name: 'Ada Lovelace' }}
        onLogout={vi.fn().mockResolvedValue(undefined)}
        compact
      />
    )
    const button = getByRole('button', { name: 'Account: Ada Lovelace' })
    expect(button.className).toContain('bg-cetus-accent')
    expect(button.className).toContain('hover:bg-cetus-accent/90')
    expect(button.className).toContain('text-slate-900')
    expect(button.textContent).toBe('AL')
  })

  it('keeps the default trigger off the compact chip classes', () => {
    const { container } = render(
      <UserDropdown
        user={{ name: 'Ada Lovelace' }}
        onLogout={vi.fn().mockResolvedValue(undefined)}
      />
    )
    const button = container.querySelector('#user-menu-button') as HTMLElement
    expect(button.className).not.toContain('bg-cetus-accent')
    expect(button.className).not.toContain('text-slate-900')
  })
})
