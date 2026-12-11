import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { fireEvent, render, screen, act, waitFor } from '@testing-library/react'

const { signOutMock, getSessionMock } = vi.hoisted(() => ({
  signOutMock: vi.fn(),
  getSessionMock: vi.fn(),
}))

vi.mock('@/lib/auth-client', () => ({
  authClient: {
    signOut: signOutMock,
    getSession: getSessionMock,
  },
}))

import { UserDropdown } from './UserDropdown'

const user = {
  name: 'Commander Vale',
  email: 'vale@cetus.dev',
  image: null,
}

// jsdom's location.reload is non-configurable; replace the whole location
// value to observe reload calls.
const replaceLocation = () => {
  const reload = vi.fn()
  const originalLocation = window.location
  Object.defineProperty(window, 'location', {
    value: { ...originalLocation, reload },
    writable: true,
    configurable: true,
  })
  return {
    reload,
    restore: () => {
      Object.defineProperty(window, 'location', {
        value: originalLocation,
        writable: true,
        configurable: true,
      })
    },
  }
}

const openMenu = async () => {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /Welcome,/ }))
  })
}

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('UserDropdown island toggle behavior', () => {
  it('renders the user greeting and toggles the menu with aria state', async () => {
    render(<UserDropdown user={user} />)

    const trigger = screen.getByRole('button', {
      name: /Welcome, Commander Vale/,
    })
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(document.getElementById('user-menu')).toHaveClass('opacity-0')

    await openMenu()
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    expect(document.getElementById('user-menu')).toHaveClass('opacity-100')
    expect(screen.getByText('vale@cetus.dev')).toBeInTheDocument()

    // Escape closes.
    await act(async () => {
      fireEvent.keyDown(document, { key: 'Escape' })
    })
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(document.getElementById('user-menu')).toHaveClass('opacity-0')

    await openMenu()
    // Outside click closes.
    await act(async () => {
      fireEvent.click(document.body)
    })
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
  })

  it('restores focus to the trigger when Escape closes from a menu link', async () => {
    render(<UserDropdown user={user} />)
    await openMenu()
    screen.getByRole('link', { name: /Profile Settings/ }).focus()
    await act(async () => {
      fireEvent.keyDown(document, { key: 'Escape' })
    })
    const trigger = screen.getByRole('button', {
      name: /Welcome, Commander Vale/,
    })
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    // The closing menu becomes inert and cannot hold focus.
    expect(trigger).toHaveFocus()
  })
})

describe('UserDropdown island logout', () => {
  it('signs out and reloads on success', async () => {
    const { reload, restore } = replaceLocation()
    signOutMock.mockResolvedValue(undefined)

    render(<UserDropdown user={user} />)
    await openMenu()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Logout/ }))
    })

    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1))
    expect(signOutMock).toHaveBeenCalledTimes(1)
    expect(getSessionMock).not.toHaveBeenCalled()
    restore()
  })

  it('shows the pending label while signing out', async () => {
    const { reload, restore } = replaceLocation()
    let resolveSignOut: (() => void) | undefined
    signOutMock.mockReturnValue(
      new Promise<void>(resolve => {
        resolveSignOut = resolve
      })
    )

    render(<UserDropdown user={user} />)
    await openMenu()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Logout/ }))
    })

    expect(
      screen.getByRole('button', { name: 'Logging out...' })
    ).toBeDisabled()

    await act(async () => {
      resolveSignOut?.()
    })
    await waitFor(() => expect(reload).toHaveBeenCalled())
    restore()
  })

  it('does not reload when the session survives a spurious signOut failure, and resets the button', async () => {
    const { reload, restore } = replaceLocation()
    signOutMock.mockRejectedValue(new Error('parse boom'))
    getSessionMock.mockResolvedValue({
      data: { session: { id: 's1' } },
      error: null,
    })
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})

    render(<UserDropdown user={user} />)
    await openMenu()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Logout/ }))
    })

    await waitFor(() => expect(consoleError).toHaveBeenCalled())
    expect(reload).not.toHaveBeenCalled()
    expect(getSessionMock).toHaveBeenCalledTimes(1)
    // Button reset so the user can retry.
    expect(screen.getByRole('button', { name: /Logout/ })).toBeEnabled()
    restore()
  })

  it('reloads when signOut failed but the session is confirmed gone', async () => {
    const { reload, restore } = replaceLocation()
    signOutMock.mockRejectedValue(new Error('parse boom'))
    getSessionMock.mockResolvedValue({ data: null, error: null })

    render(<UserDropdown user={user} />)
    await openMenu()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Logout/ }))
    })

    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1))
    restore()
  })

  it('does not reload when the session re-check itself fails', async () => {
    const { reload, restore } = replaceLocation()
    signOutMock.mockRejectedValue(new Error('network down'))
    getSessionMock.mockRejectedValue(new Error('check failed'))
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})

    render(<UserDropdown user={user} />)
    await openMenu()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Logout/ }))
    })

    await waitFor(() => expect(consoleError).toHaveBeenCalled())
    expect(reload).not.toHaveBeenCalled()
    restore()
  })
})

describe('UserDropdown island compact mode', () => {
  const longNameUser = {
    name: 'Constable Bartholomew Quacksalot of the Deep Trench',
    email: 'constable.bartholomew.quacksalot@deep-trench.cetus.example.dev',
    image: null,
  }

  const openCompactMenu = async () => {
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Account: / }))
    })
  }

  it('renders a fixed-size initials trigger with an accessible account name', () => {
    render(<UserDropdown user={user} compact />)

    const trigger = screen.getByRole('button', {
      name: 'Account: Commander Vale',
    })
    // Fixed size regardless of name length; no greeting text on the trigger.
    expect(trigger).toHaveClass('h-9', 'w-9')
    expect(trigger).toHaveTextContent('CV')
    expect(trigger).not.toHaveTextContent('Welcome,')
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
  })

  it('right-aligns the menu, clamps it to the viewport, and wraps long names inside it', async () => {
    render(<UserDropdown user={longNameUser} compact />)
    await openCompactMenu()

    const menu = document.getElementById('user-menu')
    expect(menu).toHaveClass('right-0')
    expect(menu).toHaveClass('max-w-[calc(100vw-2rem)]')
    // Long display name wraps inside the fixed-width menu...
    expect(screen.getByText(longNameUser.name)).toHaveClass('break-words')
    // ...and the long email truncates.
    expect(screen.getByText(longNameUser.email)).toHaveClass('truncate')
  })

  it('keeps the existing menu links and logout flow in compact mode', async () => {
    const { reload, restore } = replaceLocation()
    signOutMock.mockResolvedValue(undefined)

    render(<UserDropdown user={user} compact />)
    await openCompactMenu()
    expect(
      screen.getByRole('link', { name: /Profile Settings/ })
    ).toHaveAttribute('href', '/profile')
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Logout/ }))
    })
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1))
    restore()
  })

  it('closed compact menu is inert: set when closed, removed when open', async () => {
    render(<UserDropdown user={user} compact />)

    const menu = document.getElementById('user-menu')
    // The closed menu stays mounted (for the open/close transition); inert
    // keeps its links/logout out of keyboard navigation and the a11y tree.
    // (jsdom does not gate focus on inert, so the attribute is the contract.)
    expect(menu).toHaveAttribute('inert')
    expect(menu?.querySelector('#dropdown-logout-btn')).not.toBeNull()

    await openCompactMenu()
    expect(menu).not.toHaveAttribute('inert')
  })

  it('default variant gets the same inert closed menu (shared technique)', async () => {
    render(<UserDropdown user={user} />)

    const menu = document.getElementById('user-menu')
    expect(menu).toHaveAttribute('inert')

    await openMenu()
    expect(menu).not.toHaveAttribute('inert')
  })

  it('default rendering keeps the greeting trigger unchanged', () => {
    render(<UserDropdown user={user} />)

    const trigger = screen.getByRole('button', {
      name: /Welcome, Commander Vale/,
    })
    expect(trigger).toHaveClass('h-11')
    expect(trigger).not.toHaveClass('w-9')
    expect(trigger).not.toHaveAttribute('aria-label')
    // No viewport clamp on the default menu.
    expect(document.getElementById('user-menu')).not.toHaveClass(
      'max-w-[calc(100vw-2rem)]'
    )
  })
})
