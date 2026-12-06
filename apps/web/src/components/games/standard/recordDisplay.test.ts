// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { GameSessionResult } from '@cetus/app-core'
import {
    UNKNOWN_BASELINE,
    resolveRecordDisplay,
    type RecordDisplay,
} from './recordDisplay'
import type { BestBaseline } from './useGameRecords'

type ResultInput = Pick<GameSessionResult, 'score' | 'saveStatus'> | null

/** One cell of the baseline × result table. */
function cell(baseline: BestBaseline, result: ResultInput): RecordDisplay {
    return resolveRecordDisplay(baseline, result)
}

const KNOWN_0: BestBaseline = { status: 'known', value: 0 }
const KNOWN_50: BestBaseline = { status: 'known', value: 50 }
const NONE: BestBaseline = { status: 'none' }
const UNKNOWN: BestBaseline = { status: 'unknown' }

const SAVED_0: ResultInput = { score: 0, saveStatus: 'saved' }
const SAVED_50: ResultInput = { score: 50, saveStatus: 'saved' }
const SAVED_51: ResultInput = { score: 51, saveStatus: 'saved' }
const SAVED_49: ResultInput = { score: 49, saveStatus: 'saved' }
const PENDING: ResultInput = { score: 51, saveStatus: 'pending' }
const UNCONFIRMED: ResultInput = { score: 51, saveStatus: 'unconfirmed' }
const NO_STATUS: ResultInput = { score: 51 }
const NULL_RESULT: ResultInput = null

describe('resolveRecordDisplay — previous best comes only from the baseline', () => {
    it('known → the value (0 included); none/unknown → null', () => {
        expect(cell(KNOWN_50, SAVED_51)).toEqual({
            previousBest: 50,
            previousBestKind: 'known',
            isNewBest: true,
        })
        expect(cell(KNOWN_0, SAVED_51)).toMatchObject({
            previousBest: 0,
            previousBestKind: 'known',
        })
        expect(cell(NONE, SAVED_51)).toMatchObject({
            previousBest: null,
            previousBestKind: 'none',
        })
        expect(cell(UNKNOWN, SAVED_51)).toMatchObject({
            previousBest: null,
            previousBestKind: 'unknown',
        })
    })
})

describe('resolveRecordDisplay — isNewBest table (baseline × result)', () => {
    /**
     * Full table: every baseline kind against every result shape. New best
     * qualifies ONLY for a confirmed positive save over `none` or a strictly
     * higher known best — equal, pending, unconfirmed, absent, zero and
     * unknown never qualify.
     */
    const TABLE: {
        name: string
        baseline: BestBaseline
        result: ResultInput
        isNewBest: boolean
    }[] = [
        // baseline none: the first positive confirmed save qualifies.
        {
            name: 'none + saved 10',
            baseline: NONE,
            result: { score: 10, saveStatus: 'saved' },
            isNewBest: true,
        },
        {
            name: 'none + saved 0 (zero never)',
            baseline: NONE,
            result: SAVED_0,
            isNewBest: false,
        },
        {
            name: 'none + pending',
            baseline: NONE,
            result: PENDING,
            isNewBest: false,
        },
        {
            name: 'none + unconfirmed',
            baseline: NONE,
            result: UNCONFIRMED,
            isNewBest: false,
        },
        {
            name: 'none + absent status',
            baseline: NONE,
            result: NO_STATUS,
            isNewBest: false,
        },
        {
            name: 'none + null result',
            baseline: NONE,
            result: NULL_RESULT,
            isNewBest: false,
        },
        // known baseline: strictly higher confirmed saves only; equal is not New best.
        {
            name: 'known 50 + saved 51',
            baseline: KNOWN_50,
            result: SAVED_51,
            isNewBest: true,
        },
        {
            name: 'known 50 + saved 50 (equal)',
            baseline: KNOWN_50,
            result: SAVED_50,
            isNewBest: false,
        },
        {
            name: 'known 50 + saved 49',
            baseline: KNOWN_50,
            result: SAVED_49,
            isNewBest: false,
        },
        {
            name: 'known 50 + pending',
            baseline: KNOWN_50,
            result: PENDING,
            isNewBest: false,
        },
        {
            name: 'known 50 + unconfirmed',
            baseline: KNOWN_50,
            result: UNCONFIRMED,
            isNewBest: false,
        },
        {
            name: 'known 50 + absent status',
            baseline: KNOWN_50,
            result: NO_STATUS,
            isNewBest: false,
        },
        {
            name: 'known 50 + null result',
            baseline: KNOWN_50,
            result: NULL_RESULT,
            isNewBest: false,
        },
        // known 0 baseline: any positive confirmed save beats it.
        {
            name: 'known 0 + saved 51',
            baseline: KNOWN_0,
            result: SAVED_51,
            isNewBest: true,
        },
        {
            name: 'known 0 + saved 0',
            baseline: KNOWN_0,
            result: SAVED_0,
            isNewBest: false,
        },
        {
            name: 'known 0 + pending',
            baseline: KNOWN_0,
            result: PENDING,
            isNewBest: false,
        },
        // unknown baseline never qualifies — not even for a high confirmed save.
        {
            name: 'unknown + saved 51',
            baseline: UNKNOWN,
            result: SAVED_51,
            isNewBest: false,
        },
        {
            name: 'unknown + pending',
            baseline: UNKNOWN,
            result: PENDING,
            isNewBest: false,
        },
        {
            name: 'unknown + unconfirmed',
            baseline: UNKNOWN,
            result: UNCONFIRMED,
            isNewBest: false,
        },
        {
            name: 'unknown + absent status',
            baseline: UNKNOWN,
            result: NO_STATUS,
            isNewBest: false,
        },
        {
            name: 'unknown + null result',
            baseline: UNKNOWN,
            result: NULL_RESULT,
            isNewBest: false,
        },
    ]

    for (const { name, baseline, result, isNewBest } of TABLE) {
        it(`${name} → isNewBest ${isNewBest}`, () => {
            expect(cell(baseline, result).isNewBest).toBe(isNewBest)
        })
    }
})

describe('UNKNOWN_BASELINE', () => {
    it('is the unknown baseline and never yields a record', () => {
        expect(UNKNOWN_BASELINE).toEqual({ status: 'unknown' })
        expect(cell(UNKNOWN_BASELINE, SAVED_51)).toEqual({
            previousBest: null,
            previousBestKind: 'unknown',
            isNewBest: false,
        })
    })
})
