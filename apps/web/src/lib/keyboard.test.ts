import { describe, it, expect, afterEach } from 'vitest'
import { isEditableTarget, isGameKeyBlocked } from './keyboard'

describe('isEditableTarget', () => {
    it('recognizes form controls as editable keyboard targets', () => {
        expect(isEditableTarget(document.createElement('input'))).toBe(true)
        expect(isEditableTarget(document.createElement('textarea'))).toBe(true)
        expect(isEditableTarget(document.createElement('select'))).toBe(true)
        expect(isEditableTarget(document.createElement('div'))).toBe(false)
        expect(isEditableTarget(null)).toBe(false)
    })
})

describe('isGameKeyBlocked', () => {
    afterEach(() => {
        document.body.innerHTML = ''
    })

    /** Dispatch a real keydown on an element and return that event. */
    function keyDownOn(target: Element): KeyboardEvent {
        const event = new KeyboardEvent('keydown', {
            key: 'p',
            bubbles: true,
        })
        target.dispatchEvent(event)
        return event
    }

    it('blocks keys while any dialog is open', () => {
        const dialog = document.createElement('dialog')
        document.body.append(dialog)
        expect(isGameKeyBlocked(keyDownOn(document.body))).toBe(false)
        dialog.setAttribute('open', '')
        expect(isGameKeyBlocked(keyDownOn(document.body))).toBe(true)
        dialog.removeAttribute('open')
        expect(isGameKeyBlocked(keyDownOn(document.body))).toBe(false)
    })

    it('blocks already-handled events', () => {
        const event = new KeyboardEvent('keydown', {
            key: 'p',
            cancelable: true,
        })
        event.preventDefault()
        expect(isGameKeyBlocked(event)).toBe(true)
    })

    it('blocks editable targets', () => {
        const input = document.createElement('input')
        document.body.append(input)
        expect(isGameKeyBlocked(keyDownOn(input))).toBe(true)
    })

    it('blocks button and anchor descendants', () => {
        document.body.innerHTML =
            '<button id="b">Go</button><a id="a" href="/">Home</a>'
        const button = document.getElementById('b')
        const anchor = document.getElementById('a')
        if (!button || !anchor) {
            throw new Error('button/anchor fixtures missing')
        }
        expect(isGameKeyBlocked(keyDownOn(button))).toBe(true)
        expect(isGameKeyBlocked(keyDownOn(anchor))).toBe(true)
    })

    it('lets keys through on data-game-key-passthrough descendants', () => {
        // DirectionPad buttons: even focused, arrows/WASD/P must reach the
        // game handler instead of being swallowed as button keys.
        document.body.innerHTML =
            '<button id="b" data-game-key-passthrough=""><span id="s">↑</span></button>'
        const button = document.getElementById('b')
        const span = document.getElementById('s')
        if (!button || !span) {
            throw new Error('passthrough fixtures missing')
        }
        expect(isGameKeyBlocked(keyDownOn(button))).toBe(false)
        expect(isGameKeyBlocked(keyDownOn(span))).toBe(false)
    })

    it('lets plain targets through when nothing blocks them', () => {
        expect(isGameKeyBlocked(keyDownOn(document.body))).toBe(false)
    })
})
