import { afterEach, describe, expect, it } from 'vitest'
import { getPrivateCatalogUrl, normalizePrivateCatalogUrl } from '../packages/taichi-dshmarket/src/client/private-catalog-url'

const ENV_KEY = 'TAICHI_PRIVATE_CATALOG_URL'

describe('normalizePrivateCatalogUrl', () => {
  it('normalizes empty and whitespace without Node process', () => {
    expect(normalizePrivateCatalogUrl('')).toBeNull()
    expect(normalizePrivateCatalogUrl('   ')).toBeNull()
    expect(normalizePrivateCatalogUrl('  https://example.com/catalog.json  ')).toBe(
      'https://example.com/catalog.json',
    )
  })
})

describe('getPrivateCatalogUrl', () => {
  const previous = process.env[ENV_KEY]

  afterEach(() => {
    if (previous === undefined) delete process.env[ENV_KEY]
    else process.env[ENV_KEY] = previous
  })

  it('returns null when unset or whitespace', () => {
    delete process.env[ENV_KEY]
    expect(getPrivateCatalogUrl()).toBeNull()
    process.env[ENV_KEY] = '   '
    expect(getPrivateCatalogUrl()).toBeNull()
  })

  it('returns trimmed URL when set', () => {
    process.env[ENV_KEY] = '  https://example.com/catalog.json  '
    expect(getPrivateCatalogUrl()).toBe('https://example.com/catalog.json')
  })
})