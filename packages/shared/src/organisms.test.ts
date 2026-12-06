import { describe, it, expect } from 'vitest'
import { GAMES, GameID, type Game } from './games'
import {
    ORGANISM_BY_GAME,
    getOrganism,
    getDepth,
    getGamesByDepth,
    getFeaturedGames,
    getCatalogNumber,
    FEATURED_GAME_IDS,
    DEPTH_LABELS,
    type OrganismShape,
    type OrganismColor,
    type DepthZone,
} from './organisms'

const SHAPES: OrganismShape[] = [
    'orb',
    'chain',
    'spiral',
    'frond',
    'cluster',
    'lattice',
]
const COLORS: OrganismColor[] = ['teal', 'amber', 'magenta', 'ice', 'green']
const ZONES: DepthZone[] = ['shallow', 'mid', 'abyssal']

describe('organism registry', () => {
    it('assigns an organism and depth to every registered game', () => {
        for (const g of GAMES) {
            expect(ORGANISM_BY_GAME).toHaveProperty(g.id)
            const entry = ORGANISM_BY_GAME[g.id]
            expect(SHAPES).toContain(entry.organism.shape)
            expect(COLORS).toContain(entry.organism.color)
            expect(ZONES).toContain(entry.depth)
        }
    })

    it('every game record carries the matching organism + depth', () => {
        for (const g of GAMES) {
            expect(g.organism).toBeDefined()
            expect(g.depth).toBeDefined()
            expect(g.organism).toEqual(ORGANISM_BY_GAME[g.id].organism)
            expect(g.depth).toBe(ORGANISM_BY_GAME[g.id].depth)
        }
    })

    it('exposes accessors', () => {
        expect(getOrganism(GameID.REFLEX).shape).toBe('orb')
        expect(getOrganism(GameID.REFLEX).color).toBe('magenta')
        expect(getDepth(GameID.SUDOKU)).toBe('abyssal')
        expect(getDepth(GameID.REFLEX)).toBe('shallow')
    })

    it('partitions games into 9 / 10 / 4 by depth', () => {
        expect(getGamesByDepth('shallow')).toHaveLength(9)
        expect(getGamesByDepth('mid')).toHaveLength(10)
        expect(getGamesByDepth('abyssal')).toHaveLength(4)
        // no game is double-counted
        const all = [
            ...getGamesByDepth('shallow'),
            ...getGamesByDepth('mid'),
            ...getGamesByDepth('abyssal'),
        ]
        expect(all).toHaveLength(GAMES.length)
        // depth label maps for each zone
        for (const z of ZONES) {
            expect(DEPTH_LABELS[z].reading).toMatch(/\dm/)
        }
    })

    it('returns the featured five in the spec order', () => {
        expect(FEATURED_GAME_IDS).toEqual([
            GameID.REFLEX,
            GameID.BEJEWELED,
            GameID.SNAKE,
            GameID.GAME_2048,
            GameID.TETRIS,
        ])
        expect(getFeaturedGames().map(g => g.id)).toEqual(FEATURED_GAME_IDS)
    })

    it('marks the two orbiting games', () => {
        expect(ORGANISM_BY_GAME[GameID.BUBBLE_SHOOTER].organism.orb).toBe(true)
        expect(ORGANISM_BY_GAME[GameID.SATELLITE_SYNC].organism.orb).toBe(true)
        expect(ORGANISM_BY_GAME[GameID.QUICK_MATH].organism.orb).toBeFalsy()
    })

    it('no adjacent specimens in catalog order share the same shape + color', () => {
        // Catalog order: shallow → mid → abyssal, registry order within each zone.
        const catalog = [
            ...getGamesByDepth('shallow'),
            ...getGamesByDepth('mid'),
            ...getGamesByDepth('abyssal'),
        ]
        for (let i = 1; i < catalog.length; i++) {
            const prev = catalog[i - 1].organism
            const curr = catalog[i].organism
            if (prev && curr) {
                const sameShape = prev.shape === curr.shape
                const sameColor = prev.color === curr.color
                expect(
                    {
                        prev: catalog[i - 1].id,
                        curr: catalog[i].id,
                        sameShape,
                        sameColor,
                    },
                    `adjacent pair ${catalog[i - 1].id} → ${catalog[i].id} share shape+color`
                ).not.toEqual({
                    prev: catalog[i - 1].id,
                    curr: catalog[i].id,
                    sameShape: true,
                    sameColor: true,
                })
            }
        }
    })
})

describe('getCatalogNumber', () => {
    it('numbers every active game 1..N in depth-zone registry order', () => {
        const catalog = [
            ...getGamesByDepth('shallow'),
            ...getGamesByDepth('mid'),
            ...getGamesByDepth('abyssal'),
        ]
        catalog.forEach((g, i) => {
            expect(getCatalogNumber(g.id)).toBe(i + 1)
        })
    })

    it('returns undefined for an unknown id', () => {
        expect(getCatalogNumber('not_a_game' as GameID)).toBeUndefined()
    })

    it('returns undefined for an inactive game in a custom games array', () => {
        // Deactivate the first catalog game (bejeweled, shallow zone).
        const games: Game[] = GAMES.map(g =>
            g.id === GameID.BEJEWELED ? { ...g, isActive: false } : g
        )
        expect(getCatalogNumber(GameID.BEJEWELED, games)).toBeUndefined()
        // Numbering stays contiguous — the inactive slot is skipped, not padded.
        expect(getCatalogNumber(GameID.QUICK_MATH, games)).toBe(1)
    })

    it('assigns the pilot catalog numbers (snake 13, circuit_hacker 15, mine_grid 23)', () => {
        expect(getCatalogNumber(GameID.SNAKE)).toBe(13)
        expect(getCatalogNumber(GameID.CIRCUIT_HACKER)).toBe(15)
        expect(getCatalogNumber(GameID.MINE_GRID)).toBe(23)
    })
})
