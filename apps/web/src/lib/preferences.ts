/**
 * User Preferences System — web browser adapters
 *
 * Types and defaults live in `@cetus/shared/preferences`; these helpers bind
 * them to `window`, localStorage, `matchMedia` and DOM events.
 */

import {
    DEFAULT_CLIENT_PREFERENCES,
    PREFERENCES_STORAGE_KEY,
    type ClientPreferences,
    type DisplaySettings,
    type SoundSettings,
} from '@cetus/shared/preferences'

function clonePreferences(prefs: ClientPreferences): ClientPreferences {
    return {
        sound: { ...prefs.sound },
        display: { ...prefs.display },
    }
}

/**
 * Get client preferences from localStorage
 */
export function getClientPreferences(): ClientPreferences {
    if (typeof window === 'undefined') {
        return clonePreferences(DEFAULT_CLIENT_PREFERENCES)
    }

    try {
        const stored = localStorage.getItem(PREFERENCES_STORAGE_KEY)
        if (!stored) {
            return clonePreferences(DEFAULT_CLIENT_PREFERENCES)
        }

        const parsed = JSON.parse(stored)

        // Validate structure - allow partial objects, validate section-level type if present
        const isValid =
            typeof parsed === 'object' &&
            parsed !== null &&
            !Array.isArray(parsed) &&
            (parsed.sound === undefined ||
                (typeof parsed.sound === 'object' &&
                    parsed.sound !== null &&
                    !Array.isArray(parsed.sound))) &&
            (parsed.display === undefined ||
                (typeof parsed.display === 'object' &&
                    parsed.display !== null &&
                    !Array.isArray(parsed.display)))

        if (!isValid) {
            console.warn('Invalid preferences format, using defaults')
            return clonePreferences(DEFAULT_CLIENT_PREFERENCES)
        }

        // Get sound section or use defaults
        const soundData = parsed.sound || {}
        // Get display section or use defaults
        const displayData = parsed.display || {}

        // Validate and sanitize sound settings
        const validateVolume = (val: unknown, defaultVal: number): number => {
            return typeof val === 'number' && val >= 0 && val <= 100
                ? val
                : defaultVal
        }

        const soundBool = (val: unknown): boolean => {
            return typeof val === 'boolean'
                ? val
                : DEFAULT_CLIENT_PREFERENCES.sound.soundEnabled
        }

        // Validate and sanitize display settings
        const displayBool = (val: unknown): boolean => {
            return typeof val === 'boolean'
                ? val
                : DEFAULT_CLIENT_PREFERENCES.display.reducedMotion
        }

        // Build sanitized preferences with validation
        return {
            sound: {
                masterVolume: validateVolume(
                    soundData.masterVolume,
                    DEFAULT_CLIENT_PREFERENCES.sound.masterVolume
                ),
                sfxVolume: validateVolume(
                    soundData.sfxVolume,
                    DEFAULT_CLIENT_PREFERENCES.sound.sfxVolume
                ),
                musicVolume: validateVolume(
                    soundData.musicVolume,
                    DEFAULT_CLIENT_PREFERENCES.sound.musicVolume
                ),
                soundEnabled: soundBool(soundData.soundEnabled),
            },
            display: {
                reducedMotion: displayBool(displayData.reducedMotion),
            },
        }
    } catch (error) {
        console.error('Failed to load preferences:', error)
        return clonePreferences(DEFAULT_CLIENT_PREFERENCES)
    }
}

/**
 * Save client preferences to localStorage
 */
export function saveClientPreferences(preferences: ClientPreferences): void {
    if (typeof window === 'undefined') {
        return
    }

    try {
        localStorage.setItem(
            PREFERENCES_STORAGE_KEY,
            JSON.stringify(preferences)
        )

        // Dispatch custom event for other components to react
        window.dispatchEvent(
            new CustomEvent('preferences-updated', {
                detail: preferences,
            })
        )
    } catch (error) {
        console.error('Failed to save preferences:', error)
    }
}

/**
 * Update a specific sound preference
 */
export function updateSoundPreference<K extends keyof SoundSettings>(
    key: K,
    value: SoundSettings[K]
): void {
    const current = getClientPreferences()
    current.sound[key] = value
    saveClientPreferences(current)
}

/**
 * Update a specific display preference
 */
export function updateDisplayPreference<K extends keyof DisplaySettings>(
    key: K,
    value: DisplaySettings[K]
): void {
    const current = getClientPreferences()
    current.display[key] = value
    saveClientPreferences(current)
}

/**
 * Get the effective volume (master * category)
 */
export function getEffectiveVolume(
    category: 'sfx' | 'music',
    preferences?: ClientPreferences
): number {
    const prefs = preferences || getClientPreferences()

    if (!prefs.sound.soundEnabled) {
        return 0
    }

    const masterVolume = prefs.sound.masterVolume / 100
    const categoryVolume =
        category === 'sfx'
            ? prefs.sound.sfxVolume / 100
            : prefs.sound.musicVolume / 100

    return masterVolume * categoryVolume
}

/**
 * Check if reduced motion is preferred
 */
export function prefersReducedMotion(): boolean {
    if (typeof window === 'undefined') {
        return false
    }

    const prefs = getClientPreferences()

    // Check user's explicit preference first
    if (prefs.display.reducedMotion) {
        return true
    }

    // Fall back to system preference (jsdom/SSR environments may lack it)
    if (typeof window.matchMedia !== 'function') {
        return false
    }
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * Listen for preference changes
 */
export function onPreferencesChanged(
    callback: (preferences: ClientPreferences) => void
): () => void {
    if (typeof window === 'undefined') {
        return () => {}
    }

    const handler = (event: Event) => {
        const customEvent = event as CustomEvent<ClientPreferences>
        callback(customEvent.detail)
    }

    window.addEventListener('preferences-updated', handler)

    return () => {
        window.removeEventListener('preferences-updated', handler)
    }
}
