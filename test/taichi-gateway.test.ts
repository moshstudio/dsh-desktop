import { describe, expect, it } from 'vitest'
import {
  DEVELOPMENT_GATEWAY_URL,
  PRIVATE_CATALOG_PATH,
  PRODUCTION_GATEWAY_URL,
  privateCatalogUrlFromGateway,
  resolveGatewayUrl,
  resolvePrivateCatalogUrl,
} from '../src/shared/taichi-gateway'

describe('privateCatalogUrlFromGateway', () => {
  it('joins base and path without duplicate slash', () => {
    expect(privateCatalogUrlFromGateway(DEVELOPMENT_GATEWAY_URL)).toBe(
      `${DEVELOPMENT_GATEWAY_URL}${PRIVATE_CATALOG_PATH}`,
    )
    expect(privateCatalogUrlFromGateway(`${PRODUCTION_GATEWAY_URL}/`)).toBe(
      `${PRODUCTION_GATEWAY_URL}${PRIVATE_CATALOG_PATH}`,
    )
  })
})

describe('resolvePrivateCatalogUrl', () => {
  it('prefers explicit non-empty TAICHI_PRIVATE_CATALOG_URL', async () => {
    const fetchImpl: typeof fetch = async () => {
      throw new Error('probe should not run')
    }
    await expect(resolvePrivateCatalogUrl({
      TAICHI_PRIVATE_CATALOG_URL: '  https://example.com/catalog.json  ',
    }, { fetchImpl })).resolves.toBe('https://example.com/catalog.json')
  })

  it('uses the local catalog when the local gateway is healthy', async () => {
    const fetchImpl: typeof fetch = async () =>
      new Response(JSON.stringify({ ok: true }), { status: 200 })
    await expect(resolvePrivateCatalogUrl({}, { fetchImpl })).resolves.toBe(
      privateCatalogUrlFromGateway(DEVELOPMENT_GATEWAY_URL),
    )
  })

  it('uses the production catalog when the local gateway is down', async () => {
    const fetchImpl: typeof fetch = async () => {
      throw new Error('connect ECONNREFUSED')
    }
    await expect(resolvePrivateCatalogUrl({}, { fetchImpl })).resolves.toBe(
      privateCatalogUrlFromGateway(PRODUCTION_GATEWAY_URL),
    )
  })

  it('follows TAICHI_GATEWAY_URL when no catalog override is set', async () => {
    const fetchImpl: typeof fetch = async () => {
      throw new Error('probe should not run')
    }
    await expect(resolvePrivateCatalogUrl({
      TAICHI_GATEWAY_URL: ' https://gateway.example/ ',
    }, { fetchImpl })).resolves.toBe(
      privateCatalogUrlFromGateway('https://gateway.example'),
    )
  })
})

describe('resolveGatewayUrl (shared)', () => {
  it('matches development-environment probe semantics', async () => {
    const ok: typeof fetch = async () =>
      new Response(JSON.stringify({ ok: true }), { status: 200 })
    await expect(resolveGatewayUrl({}, { fetchImpl: ok })).resolves.toBe(DEVELOPMENT_GATEWAY_URL)
    const refused: typeof fetch = async () => {
      throw new Error('connect ECONNREFUSED')
    }
    await expect(resolveGatewayUrl({}, { fetchImpl: refused })).resolves.toBe(PRODUCTION_GATEWAY_URL)
  })
})
