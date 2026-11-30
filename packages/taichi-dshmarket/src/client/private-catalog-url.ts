/**
 * Private catalog URL for the browser client.
 * Build-time tsdown `define` replaces `process.env.*` with string literals.
 *
 * Same outcome as main `resolveGatewayUrl` (local when up, else production), but
 * the browser probes the local catalog URL itself: gateway `/health` often lacks
 * CORS, while `/dsh/plugins.json` already sends Access-Control-Allow-Origin.
 */

const LOCAL_CATALOG_PROBE_MS = 1_000

export interface PrivateCatalogUrlProbe {
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

export function normalizePrivateCatalogUrl(raw: string): string | null {
  const value = raw.trim()
  return value === '' ? null : value
}

function catalogUrlFromGateway(base: string, path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`
  return `${base.trim().replace(/\/$/u, '')}${normalizedPath}`
}

async function localCatalogReachable(
  catalogUrl: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<boolean> {
  const controller = new AbortController()
  const timer = setTimeout(() => { controller.abort() }, timeoutMs)
  try {
    const response = await fetchImpl(catalogUrl, {
      method: 'GET',
      headers: { accept: 'application/json' },
      cache: 'no-store',
      signal: controller.signal,
    })
    return response.ok
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Explicit build-time `TAICHI_PRIVATE_CATALOG_URL` wins.
 * Otherwise local catalog when reachable, else production.
 */
export async function resolvePrivateCatalogUrl(
  probe: PrivateCatalogUrlProbe = {},
): Promise<string> {
  const override = normalizePrivateCatalogUrl(process.env.TAICHI_PRIVATE_CATALOG_URL ?? '')
  if (override !== null) return override

  const localUrl = (process.env.TAICHI_DEVELOPMENT_GATEWAY_URL ?? '').trim().replace(/\/$/u, '')
  const productionUrl = (process.env.TAICHI_PRODUCTION_GATEWAY_URL ?? '').trim().replace(/\/$/u, '')
  const catalogPath = (process.env.TAICHI_PRIVATE_CATALOG_PATH ?? '/dsh/plugins.json').trim() || '/dsh/plugins.json'
  const fetchImpl = probe.fetchImpl ?? fetch
  const timeoutMs = probe.timeoutMs ?? LOCAL_CATALOG_PROBE_MS

  if (localUrl !== '') {
    const localCatalog = catalogUrlFromGateway(localUrl, catalogPath)
    if (await localCatalogReachable(localCatalog, fetchImpl, timeoutMs)) return localCatalog
  }
  if (productionUrl !== '') return catalogUrlFromGateway(productionUrl, catalogPath)
  return catalogUrlFromGateway(localUrl || 'http://127.0.0.1:8787', catalogPath)
}
