import { describe, expect, it } from 'vitest'
import { mergeOfficialWithPrivate } from '../packages/taichi-dshmarket/src/client/private-catalog-merge'
import type { Registry } from '../packages/taichi-dshmarket/src/registry'

const official: Registry = {
  updated: '2026-11-01',
  count: 1,
  categories: { productivity: { zh: '效率', en: 'Productivity' } },
  plugins: [{
    name: 'official-one',
    owner: 'o',
    url: 'https://github.com/o/official-one',
    category: 'productivity',
    description: { zh: '官方', en: 'Official' },
    npm: 'official-one',
    install: 'official-one',
    added: '2026-11-01T00:00:00.000Z',
  }],
}

describe('mergeOfficialWithPrivate', () => {
  it('appends private entries and prefers official on url/npm clash', () => {
    const privateBody = {
      updated: '2026-11-27',
      plugins: [
        {
          entry: {
            name: 'taichi-dsh-official-doc',
            owner: 't',
            url: 'https://github.com/t/taichi-dsh-official-doc',
            category: ['productivity'],
            description: { zh: '私有', en: 'Private' },
            npm: 'taichi-dsh-official-doc',
            install: 'taichi-dsh-official-doc',
            added: '2026-11-27T00:00:00.000Z',
          },
          issuedAt: '2026-11-27T05:00:00.000Z',
          expiresAt: '2026-12-27T05:00:00.000Z',
          signature: 'dGVzdA==',
        },
        {
          entry: {
            name: 'clash',
            owner: 't',
            url: 'https://github.com/o/official-one',
            category: ['productivity'],
            npm: 'other-name',
            install: 'x',
            added: '2026-11-27T00:00:00.000Z',
          },
          issuedAt: '2026-11-27T05:00:00.000Z',
          expiresAt: '2026-12-27T05:00:00.000Z',
          signature: 'dGVzdA==',
        },
      ],
    }
    const { registry, signatures } = mergeOfficialWithPrivate(official, privateBody)
    expect(registry.plugins.map(p => p.name)).toEqual(['official-one', 'taichi-dsh-official-doc'])
    expect(registry.count).toBe(2)
    expect(registry.updated).toBe('2026-11-01')
    expect(signatures.has('https://github.com/t/taichi-dsh-official-doc')).toBe(true)
    expect(signatures.has('https://github.com/o/official-one')).toBe(false)
  })

  it('returns official-only when private body is unusable', () => {
    const { registry, privateError } = mergeOfficialWithPrivate(official, null)
    expect(registry.plugins).toHaveLength(1)
    expect(privateError).not.toBeNull()
  })

  it('skips private entries without description object', () => {
    const privateBody = {
      plugins: [{
        entry: {
          name: 'no-desc',
          owner: 't',
          url: 'https://github.com/t/no-desc',
          category: 'productivity',
          install: 'no-desc',
          added: '2026-11-27T00:00:00.000Z',
        },
        issuedAt: '2026-11-27T05:00:00.000Z',
        expiresAt: '2026-12-27T05:00:00.000Z',
        signature: 'dGVzdA==',
      }],
    }
    const { registry, privateError } = mergeOfficialWithPrivate(official, privateBody)
    expect(registry.plugins).toHaveLength(1)
    expect(privateError).toMatch(/no valid signed entries/i)
  })
})