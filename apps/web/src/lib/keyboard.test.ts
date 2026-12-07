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

        const textarea = document.createElement('textarea')
        document.body.append(textarea)
        expect(isGameKeyBlocked(keyDownOn(textarea))).toBe(true)

        const select = document.createElement('select')
        document.body.append(select)
        expect(isGameKeyBlocked(keyDownOn(select))).toBe(true)

        const editable = document.createElement('div')
        editable.setAttribute('contenteditable', 'true')
        // jsdom never computes isContentEditable from the attribute; give
        // the fixture the value a real browser would derive.
        Object.defineProperty(editable, 'isContentEditable', {
            value: true,
            configurable: true,
        })
        document.body.append(editable)
        expect(isGameKeyBlocked(keyDownOn(editable))).toBe(true)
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

    it('blocks keys on descendants of a button or anchor', () => {
        document.body.innerHTML =
            '<button id="b"><span id="label">Go</span></button><a id="a" href="/"><span id="link-label">Home</span></a>'
        const label = document.getElementById('label')
        const linkLabel = document.getElementById('link-label')
        if (!label || !linkLabel) {
            throw new Error('label fixtures missing')
        }
        expect(isGameKeyBlocked(keyDownOn(label))).toBe(true)
        expect(isGameKeyBlocked(keyDownOn(linkLabel))).toBe(true)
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

    it('blocks keys inside an open dialog (including on its controls)', () => {
        document.body.innerHTML =
            '<dialog id="d" open><button id="inner">Resume</button></dialog>'
        const inner = document.getElementById('inner')
        const dialog = document.getElementById('d')
        if (!inner || !dialog) {
            throw new Error('dialog fixtures missing')
        }
        expect(isGameKeyBlocked(keyDownOn(inner))).toBe(true)
        expect(isGameKeyBlocked(keyDownOn(dialog))).toBe(true)
    })

    it('lets keys through while only the native reward dialog is open', () => {
        // The reward dialog does not pause the run and acts only on Escape
        // through its own cancel listener — the live game beneath it keeps
        // its keyboard (HPA-1293 reward presentation).
        document.body.innerHTML =
            '<dialog id="reward" open data-cetus-reward-dialog></dialog>'
        const reward = document.getElementById('reward')
        if (!reward) {
            throw new Error('reward fixture missing')
        }
        expect(isGameKeyBlocked(keyDownOn(document.body))).toBe(false)
        expect(isGameKeyBlocked(keyDownOn(reward))).toBe(false)
    })

    it('blocks keys when a regular sheet is open alongside the reward dialog', () => {
        document.body.innerHTML =
            '<dialog id="sheet" open></dialog>' +
            '<dialog id="reward" open data-cetus-reward-dialog></dialog>'
        expect(isGameKeyBlocked(keyDownOn(document.body))).toBe(true)
    })

    it('lets a focused tabIndex=-1 board host through when no dialog is open', () => {
        const host = document.createElement('div')
        host.setAttribute('tabindex', '-1')
        document.body.append(host)
        host.focus()
        expect(document.activeElement).toBe(host)
        expect(isGameKeyBlocked(keyDownOn(host))).toBe(false)
    })

    it('lets plain targets through when nothing blocks them', () => {
        expect(isGameKeyBlocked(keyDownOn(document.body))).toBe(false)
    })
})
