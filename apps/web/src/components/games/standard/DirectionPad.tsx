import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { cn } from '@/lib/utils'

export interface DirectionPadProps<T extends string> {
  /** Press began for a game direction. */
  onPress: (direction: T) => void
  /** Optional release; omitted by games that only need press events. */
  onRelease?: (direction: T) => void
  /** Pad position → game direction. */
  layout: { up: T; down: T; left: T; right: T }
  /** Accessible names; default 'Up' | 'Down' | 'Left' | 'Right'. */
  labels?: Partial<{ up: string; down: string; left: string; right: string }>
  /** Blocks every press and releases any held direction. */
  disabled?: boolean
  className?: string
}

type PadPosition = 'up' | 'down' | 'left' | 'right'

const GLYPHS: Record<PadPosition, string> = {
  up: '↑',
  down: '↓',
  left: '←',
  right: '→',
}

const DEFAULT_LABELS: Record<PadPosition, string> = {
  up: 'Up',
  down: 'Down',
  left: 'Left',
  right: 'Right',
}

const BUTTON_CLASSES = cn(
  'flex h-14 w-14 select-none items-center justify-center rounded-xl border-2',
  'border-cetus-accent/50 bg-cetus-accent/10 text-2xl leading-none text-cetus-accent',
  'cursor-pointer touch-none transition-colors',
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cetus-accent/60',
  'disabled:pointer-events-none disabled:opacity-50'
)

const PRESSED_CLASSES = 'border-cetus-accent bg-cetus-accent/35'

/**
 * Shared, game-agnostic touch D-pad (web twin of the mobile HeldDpad).
 * Every press is owned by the input that started it: pointer holds release
 * only on events carrying the owning pointerId, keyboard holds only on the
 * matching key-up — or on blur, since focus loss sends key-up elsewhere.
 * Click-only activation (assistive input) dispatches a single press+release,
 * while the browser's pointer-up-then-click sequence and the prevented
 * keyboard click never double-fire. Disabling, unmounting or remapping the
 * layout fully clears a held press, releasing the direction that was
 * actually pressed. Nothing synthetic is ever dispatched to the game.
 */
export function DirectionPad<T extends string>({
  onPress,
  onRelease,
  layout,
  labels,
  disabled = false,
  className,
}: DirectionPadProps<T>) {
  const names = { ...DEFAULT_LABELS, ...labels }
  const shared = { disabled, onPress, onRelease }
  return (
    <div
      role="group"
      aria-label="Direction pad"
      className={cn('grid grid-cols-3 gap-2', className)}
      style={{
        gridTemplateAreas: "'. up .' 'left . right' '. down .'",
      }}
    >
      <PadButton
        position="up"
        direction={layout.up}
        label={names.up}
        {...shared}
      />
      <PadButton
        position="left"
        direction={layout.left}
        label={names.left}
        {...shared}
      />
      <PadButton
        position="right"
        direction={layout.right}
        label={names.right}
        {...shared}
      />
      <PadButton
        position="down"
        direction={layout.down}
        label={names.down}
        {...shared}
      />
    </div>
  )
}

/** The input that owns the active press; releases must match it. */
type PressOwner =
  | { type: 'pointer'; pointerId: number }
  | { type: 'key'; key: string }
  | { type: 'click' }

interface ActivePress<T extends string> {
  owner: PressOwner
  direction: T
}

interface PadButtonProps<T extends string> {
  position: PadPosition
  direction: T
  label: string
  disabled: boolean
  onPress: (direction: T) => void
  onRelease?: (direction: T) => void
}

function PadButton<T extends string>({
  position,
  direction,
  label,
  disabled,
  onPress,
  onRelease,
}: PadButtonProps<T>) {
  const [pressed, setPressed] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)
  // Latest callbacks so per-render inline functions stay reachable from
  // effects and stale handlers without re-subscribing.
  const callbacksRef = useRef({ onPress, onRelease })
  callbacksRef.current = { onPress, onRelease }
  // The one active press, tagged with its owning input and the direction it
  // pressed, so release paths can match the owner and a layout remap can
  // still release the direction that was actually pressed.
  const activeRef = useRef<ActivePress<T> | null>(null)

  const beginPress = useCallback(
    (owner: PressOwner) => {
      if (activeRef.current) {
        return false
      }
      activeRef.current = { owner, direction }
      setPressed(true)
      callbacksRef.current.onPress(direction)
      return true
    },
    [direction]
  )

  const endPress = useCallback(() => {
    const active = activeRef.current
    if (!active) {
      return
    }
    activeRef.current = null
    setPressed(false)
    if (active.owner.type === 'pointer') {
      const button = buttonRef.current
      if (button?.hasPointerCapture?.(active.owner.pointerId)) {
        button.releasePointerCapture(active.owner.pointerId)
      }
    }
    callbacksRef.current.onRelease?.(active.direction)
  }, [])

  const ownsPointerEvent = (
    event: ReactPointerEvent<HTMLButtonElement>
  ): boolean => {
    const active = activeRef.current
    return (
      active?.owner.type === 'pointer' &&
      active.owner.pointerId === event.pointerId
    )
  }

  const handlePointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (disabled || event.button !== 0) {
      return
    }
    // Keep mouse/touch presses from moving focus onto the button: a focused
    // button would otherwise swallow the game's arrow/WASD/P keys (see
    // isGameKeyBlocked). Keyboard Tab focus still works, and the
    // data-game-key-passthrough marker below lets game keys through there.
    event.preventDefault()
    if (!beginPress({ type: 'pointer', pointerId: event.pointerId })) {
      return
    }
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }

  const handlePointerUp = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (!ownsPointerEvent(event)) {
      return
    }
    endPress()
  }

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== 'Enter' && event.key !== ' ') {
      return
    }
    // Prevent the button's built-in click BEFORE discarding repeats: an
    // un-prevented Enter repeat would let the browser synthesize a
    // detail-0 click that the click-only path accepts, activating a
    // remapped direction without a fresh key press.
    event.preventDefault()
    if (disabled || event.repeat) {
      return
    }
    beginPress({ type: 'key', key: event.key })
  }

  const handleKeyUp = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== 'Enter' && event.key !== ' ') {
      return
    }
    // Stop Firefox synthesizing a Space click on keyup (it fires even when
    // keydown was prevented): after endPress clears the owner, that click
    // would look assistive (detail 0) and double-fire press+release.
    event.preventDefault()
    const active = activeRef.current
    if (active?.owner.type !== 'key' || active.owner.key !== event.key) {
      return
    }
    endPress()
  }

  const handleBlur = () => {
    // Key-up goes to the new focus target once focus leaves; end a
    // keyboard-owned hold so the direction cannot stick.
    if (activeRef.current?.owner.type === 'key') {
      endPress()
    }
  }

  const handleClick = (event: ReactMouseEvent<HTMLButtonElement>) => {
    // detail 0 marks a click-only activation (screen reader, programmatic
    // click) that needs its own press+release; a click following the pointer
    // sequence has detail >= 1 and was already dispatched through
    // pointerdown/pointerup, and the keyboard sequence is preventDefault'ed
    // on keydown so it never generates a click at all.
    if (disabled || event.detail !== 0) {
      return
    }
    if (beginPress({ type: 'click' })) {
      endPress()
    }
  }

  // A held press ends when the pad is disabled...
  useEffect(() => {
    if (disabled) {
      endPress()
    }
  }, [disabled, endPress])

  // ...or when the button's direction is remapped or the pad unmounts,
  // releasing the direction that was actually pressed.
  useEffect(() => {
    const held = direction
    return () => {
      if (activeRef.current?.direction === held) {
        endPress()
      }
    }
  }, [direction, endPress])

  return (
    <button
      ref={buttonRef}
      type="button"
      data-game-key-passthrough=""
      aria-label={label}
      aria-disabled={disabled || undefined}
      disabled={disabled}
      className={cn(BUTTON_CLASSES, pressed && PRESSED_CLASSES)}
      style={{ gridArea: position }}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onLostPointerCapture={handlePointerUp}
      onKeyDown={handleKeyDown}
      onKeyUp={handleKeyUp}
      onBlur={handleBlur}
      onClick={handleClick}
    >
      {GLYPHS[position]}
    </button>
  )
}
