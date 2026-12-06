import type { ButtonHTMLAttributes } from 'react'
import { cn } from '../../lib/utils'
import type { ButtonSize, ButtonVariant } from '../../variants'

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  size?: ButtonSize
}

const buttonVariants = {
  variant: {
    default: 'bg-primary text-primary-foreground hover:bg-primary/90',
    destructive:
      'bg-destructive text-destructive-foreground hover:bg-destructive/90',
    outline:
      'border-2 border-cetus-accent text-cetus-accent bg-transparent hover:bg-cetus-accent hover:text-slate-900',
    secondary:
      'bg-gradient-to-r from-slate-700 to-slate-800 text-white border border-slate-600 hover:from-slate-600 hover:to-slate-700',
    ghost: 'hover:bg-accent hover:text-accent-foreground',
    link: 'text-primary underline-offset-4 hover:underline',
    primary:
      'bg-gradient-to-r from-[var(--cetus-btn-from)] to-[var(--cetus-btn-to)] text-white shadow-lg shadow-cetus-accent-2/25 hover:from-cetus-accent hover:to-cetus-accent-2',
  },
  size: {
    default: 'h-10 px-4 py-2',
    sm: 'h-9 rounded-md px-3',
    lg: 'h-11 rounded-md px-8',
    icon: 'h-10 w-10',
  },
} satisfies {
  variant: Record<ButtonVariant, string>
  size: Record<ButtonSize, string>
}

const defaultClasses =
  'inline-flex items-center justify-center whitespace-nowrap rounded-md text-sm font-medium ring-offset-background transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50'

// Add sci-fi specific classes for the theme
const sciFiClasses =
  'relative overflow-hidden font-bold transition-colors focus:outline-none focus:ring-2 focus:ring-cetus-accent/50'

/** The shared Button look, for elements that must not be a <button>
 * (e.g. an anchor that keeps middle-click / open-in-new-tab semantics). */
export function buttonClassName(
  variant: ButtonVariant = 'default',
  size: ButtonSize = 'default',
  className?: string
): string {
  return cn(
    defaultClasses,
    sciFiClasses,
    buttonVariants.variant[variant],
    buttonVariants.size[size],
    variant === 'primary' && 'hover-glow-cyan',
    className
  )
}

export function Button({
  variant = 'default',
  size = 'default',
  className,
  children,
  ...rest
}: ButtonProps) {
  return (
    <button className={buttonClassName(variant, size, className)} {...rest}>
      <span className="relative z-10 flex items-center gap-2">{children}</span>
    </button>
  )
}
