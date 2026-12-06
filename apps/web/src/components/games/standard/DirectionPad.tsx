import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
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
 * Pointer presses capture the pointer; release fires once per press on
 * pointerup, pointercancel, lostpointercapture, disable and unmount.
 * Enter/Space activate assistively without dispatching anything synthetic
 * to the game, and pointer interaction never double-fires via click.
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
  const pressedRef = useRef(false)
  const pointerIdRef = useRef<number | null>(null)
  // Latest callbacks so per-render inline functions stay reachable from
  // effects and stale handlers without re-subscribing.
  const callbacksRef = useRef({ onPress, onRelease })
  callbacksRef.current = { onPress, onRelease }

  // Keyboard and pointer activation share one guard: extra pointers, key
  // repeats and duplicate release events can never double-fire.
  const press = useCallback(() => {
    if (pressedRef.current) {
      return
    }
    pressedRef.current = true
    setPressed(true)
    callbacksRef.current.onPress(direction)
  }, [direction])

  const release = useCallback(() => {
    if (!pressedRef.current) {
      return
    }
    pressedRef.current = false
    const pointerId = pointerIdRef.current
    pointerIdRef.current = null
    setPressed(false)
    if (pointerId !== null) {
      const button = buttonRef.current
      if (button?.hasPointerCapture?.(pointerId)) {
        button.releasePointerCapture(pointerId)
      }
    }
    callbacksRef.current.onRelease?.(direction)
  }, [direction])

  const handlePointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (disabled || pressedRef.current) {
      return
    }
    pointerIdRef.current = event.pointerId
    event.currentTarget.setPointerCapture?.(event.pointerId)
    press()
  }

  const handlePointerUp = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (
      pointerIdRef.current !== null &&
      event.pointerId !== pointerIdRef.current
    ) {
      return
    }
    release()
  }

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (disabled || event.repeat) {
      return
    }
    if (event.key !== 'Enter' && event.key !== ' ') {
      return
    }
    // Prevent the button's built-in click so activation dispatches once.
    event.preventDefault()
    press()
  }

  const handleKeyUp = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== 'Enter' && event.key !== ' ') {
      return
    }
    release()
  }

  // A held press ends when the pad is disabled or the button unmounts.
  useEffect(() => {
    if (disabled) {
      release()
    }
  }, [disabled, release])
  useEffect(
    () => () => {
      if (pressedRef.current) {
        callbacksRef.current.onRelease?.(direction)
      }
    },
    [direction]
  )

  return (
    <button
      ref={buttonRef}
      type="button"
      aria-label={label}
      aria-disabled={disabled || undefined}
      disabled={disabled}
      className={cn(BUTTON_CLASSES, pressed && PRESSED_CLASSES)}
      style={{ gridArea: position }}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
      onPointerCancel={() => release()}
      onLostPointerCapture={() => release()}
      onKeyDown={handleKeyDown}
      onKeyUp={handleKeyUp}
    >
      {GLYPHS[position]}
    </button>
  )
}
