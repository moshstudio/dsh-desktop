import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  normalizePrivateCatalogUrl,
  resolvePrivateCatalogUrl,
} from '../packages/taichi-dshmarket/src/client/private-catalog-url'

const OVERRIDE = 'TAICHI_PRIVATE_CATALOG_URL'
const DEV = 'TAICHI_DEVELOPMENT_GATEWAY_URL'
const PROD = 'TAICHI_PRODUCTION_GATEWAY_URL'
const PATH = 'TAICHI_PRIVATE_CATALOG_PATH'

const KEYS = [OVERRIDE, DEV, PROD, PATH] as const

describe('normalizePrivateCatalogUrl', () => {
  it('normalizes empty and whitespace without Node process', () => {
    expect(normalizePrivateCatalogUrl('')).toBeNull()
    expect(normalizePrivateCatalogUrl('   ')).toBeNull()
    expect(normalizePrivateCatalogUrl('  https://example.com/catalog.json  ')).toBe(
      'https://example.com/catalog.json',
    )
  })
})

describe('resolvePrivateCatalogUrl (client)', () => {
  const previous = Object.fromEntries(KEYS.map(key => [key, process.env[key]]))

  afterEach(() => {
    for (const key of KEYS) {
      const value = previous[key]
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })

  function seedBases() {
    process.env[DEV] = 'http://127.0.0.1:8787'
    process.env[PROD] = 'https://taichi-gateway.moshangwangluo.com'
    process.env[PATH] = '/dsh/plugins.json'
    delete process.env[OVERRIDE]
  }

  it('returns the explicit override without probing', async () => {
    seedBases()
    process.env[OVERRIDE] = '  https://example.com/catalog.json  '
    const fetchImpl = vi.fn(async () => {
      throw new Error('probe should not run')
    })
    await expect(resolvePrivateCatalogUrl({ fetchImpl })).resolves.toBe(
      'https://example.com/catalog.json',
    )
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('uses the local catalog when it responds ok', async () => {
    seedBases()
    const fetchImpl: typeof fetch = async input => {
      expect(String(input)).toBe('http://127.0.0.1:8787/dsh/plugins.json')
      return new Response('{"plugins":[]}', { status: 200 })
    }
    await expect(resolvePrivateCatalogUrl({ fetchImpl })).resolves.toBe(
      'http://127.0.0.1:8787/dsh/plugins.json',
    )
  })

  it('falls back to production when the local catalog is unreachable', async () => {
    seedBases()
    const fetchImpl: typeof fetch = async () => {
      throw new Error('connect ECONNREFUSED')
    }
    await expect(resolvePrivateCatalogUrl({ fetchImpl })).resolves.toBe(
      'https://taichi-gateway.moshangwangluo.com/dsh/plugins.json',
    )
  })

  it('falls back to production when the local catalog returns an error', async () => {
    seedBases()
    const fetchImpl: typeof fetch = async () =>
      new Response('error', { status: 503 })
    await expect(resolvePrivateCatalogUrl({ fetchImpl })).resolves.toBe(
      'https://taichi-gateway.moshangwangluo.com/dsh/plugins.json',
    )
  })
})
