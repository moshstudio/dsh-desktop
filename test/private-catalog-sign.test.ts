import { generateKeyPairSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { canonicalJson } from '../packages/taichi-dshmarket/src/private-catalog-canonical'
import {
  buildSignMessage,
  signPluginForTests,
  verifySignedPlugin,
  PRIVATE_CATALOG_CLOCK_SKEW_MS,
} from '../packages/taichi-dshmarket/src/private-catalog-sign'

describe('canonicalJson', () => {
  it('sorts object keys recursively and keeps array order', () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe('{"a":{"c":3,"d":2},"b":1}')
    expect(canonicalJson([2, 1])).toBe('[2,1]')
  })
})

describe('verifySignedPlugin', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const spki = publicKey.export({ type: 'spki', format: 'der' }) as Buffer
  const entry = {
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
  }
  const issuedAt = '2026-11-27T05:00:00.000Z'
  const expiresAt = '2026-12-27T05:00:00.000Z'
  const now = Date.parse('2026-11-27T06:00:00.000Z')

  it('accepts a valid signature', () => {
    const signature = signPluginForTests({ entry, issuedAt, expiresAt }, privateKey)
    const result = verifySignedPlugin({ entry, issuedAt, expiresAt, signature }, spki, now)
    expect(result).toEqual({ ok: true, entry })
  })

  it('rejects tampered entry, expired, and bad signature', () => {
    const signature = signPluginForTests({ entry, issuedAt, expiresAt }, privateKey)
    expect(verifySignedPlugin({
      entry: { ...entry, npm: 'evil' }, issuedAt, expiresAt, signature,
    }, spki, now).ok).toBe(false)
    expect(verifySignedPlugin({
      entry, issuedAt, expiresAt: '2026-11-27T05:30:00.000Z', signature,
    }, spki, now).ok).toBe(false)
    const badSig = verifySignedPlugin({
      entry, issuedAt, expiresAt, signature: Buffer.alloc(64).toString('base64'),
    }, spki, now)
    expect(badSig.ok).toBe(false)
    if (!badSig.ok) expect(badSig.reason).toBe('bad-signature')
  })

  it('allows clock skew on expiresAt boundary', () => {
    const signature = signPluginForTests({ entry, issuedAt, expiresAt }, privateKey)
    const justAfter = Date.parse(expiresAt) + PRIVATE_CATALOG_CLOCK_SKEW_MS
    expect(verifySignedPlugin({ entry, issuedAt, expiresAt, signature }, spki, justAfter).ok).toBe(true)
    expect(verifySignedPlugin({
      entry, issuedAt, expiresAt, signature,
    }, spki, justAfter + 1).ok).toBe(false)
  })
})