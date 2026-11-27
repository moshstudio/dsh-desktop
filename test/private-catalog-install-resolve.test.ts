import { generateKeyPairSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { resolveCuratedPluginEntry } from '../packages/taichi-dshmarket/src/private-catalog-resolve'
import { signPluginForTests } from '../packages/taichi-dshmarket/src/private-catalog-sign'
import type { RegistryPlugin } from '../packages/taichi-dshmarket/src/registry'

function sampleEntry(overrides: Partial<RegistryPlugin> = {}): RegistryPlugin {
  return {
    name: 'taichi-dsh-official-doc',
    owner: 'taichi',
    url: 'https://github.com/example/taichi-dsh-official-doc',
    category: ['productivity'],
    description: { zh: '公文', en: 'Docs' },
    npm: 'taichi-dsh-official-doc',
    install: 'taichi-dsh-official-doc',
    version: '0.2.0',
    downloads: 1,
    added: '2026-11-27T00:00:00.000Z',
    ...overrides,
  }
}

describe('resolveCuratedPluginEntry', () => {
  const url = 'https://github.com/example/taichi-dsh-official-doc'
  const official = [sampleEntry()]

  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const testSpki = publicKey.export({ type: 'spki', format: 'der' }) as Buffer
  const issuedAt = '2026-11-27T05:00:00.000Z'
  const expiresAt = '2026-12-27T05:00:00.000Z'
  const nowMs = Date.parse('2026-11-27T06:00:00.000Z')

  function signedPayload(entry: RegistryPlugin) {
    const signature = signPluginForTests({ entry, issuedAt, expiresAt }, privateKey)
    return { entry, issuedAt, expiresAt, signature }
  }

  it('falls back to official registry when unsigned', () => {
    const resolved = resolveCuratedPluginEntry({ url, officialPlugins: official })
    expect(resolved).toEqual({ ok: true, entry: official[0], via: 'official' })
  })

  it('rejects when unsigned and not in official registry', () => {
    const resolved = resolveCuratedPluginEntry({ url, officialPlugins: [] })
    expect(resolved.ok).toBe(false)
    if (!resolved.ok) {
      expect(resolved.status).toBe(400)
      expect(resolved.error).toMatch(/curated registry/i)
    }
  })

  it('accepts valid signature without official list', () => {
    const entry = sampleEntry()
    const resolved = resolveCuratedPluginEntry({
      url,
      signedPlugin: signedPayload(entry),
      officialPlugins: [],
      publicKeySpki: testSpki,
      nowMs,
    })
    expect(resolved).toEqual({ ok: true, entry, via: 'signed' })
  })

  it('rejects signed entry when request url does not match', () => {
    const entry = sampleEntry()
    const resolved = resolveCuratedPluginEntry({
      url: 'https://github.com/other/repo',
      signedPlugin: signedPayload(entry),
      officialPlugins: official,
      publicKeySpki: testSpki,
      nowMs,
    })
    expect(resolved.ok).toBe(false)
    if (!resolved.ok) expect(resolved.status).toBe(400)
  })

  it('rejects bad signature without falling back to official', () => {
    const entry = sampleEntry()
    const payload = signedPayload(entry)
    const resolved = resolveCuratedPluginEntry({
      url,
      signedPlugin: {
        ...payload,
        signature: Buffer.alloc(64).toString('base64'),
      },
      officialPlugins: official,
      publicKeySpki: testSpki,
      nowMs,
    })
    expect(resolved.ok).toBe(false)
    if (!resolved.ok) {
      expect(resolved.status).toBe(400)
      expect(resolved.error).toBe('signed plugin verification failed: bad-signature')
    }
  })

  it('includes verify reason when signature expired', () => {
    const entry = sampleEntry()
    const expiredIssued = '2025-12-01T00:00:00.000Z'
    const expiredAt = '2026-01-01T00:00:00.000Z'
    const resolved = resolveCuratedPluginEntry({
      url,
      signedPlugin: {
        entry,
        issuedAt: expiredIssued,
        expiresAt: expiredAt,
        signature: signPluginForTests({ entry, issuedAt: expiredIssued, expiresAt: expiredAt }, privateKey),
      },
      officialPlugins: official,
      publicKeySpki: testSpki,
      nowMs,
    })
    expect(resolved.ok).toBe(false)
    if (!resolved.ok) {
      expect(resolved.error).toBe('signed plugin verification failed: expired')
    }
  })
})