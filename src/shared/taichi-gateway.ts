/** Local gateway HTTP base (account API listens on 8787, not Postgres 5432). */
export const DEVELOPMENT_GATEWAY_URL = 'http://127.0.0.1:8787'

/** Public gateway used when the local process is not the build target. */
export const PRODUCTION_GATEWAY_URL = 'https://taichi-gateway.moshangwangluo.com'

/** Path of the signed private plugin catalog on a Taichi gateway. */
export const PRIVATE_CATALOG_PATH = '/dsh/plugins.json'

const LOCAL_GATEWAY_PROBE_MS = 1_000

export interface GatewayUrlProbe {
  fetchImpl?: typeof fetch
  timeoutMs?: number
  localUrl?: string
  productionUrl?: string
}

export function privateCatalogUrlFromGateway(base: string): string {
  return `${base.trim().replace(/\/$/u, '')}${PRIVATE_CATALOG_PATH}`
}

function configuredGatewayUrl(env: NodeJS.ProcessEnv): string | undefined {
  const configured = env.TAICHI_GATEWAY_URL?.trim().replace(/\/$/u, '')
  return configured === undefined || configured === '' ? undefined : configured
}

function configuredPrivateCatalogUrl(env: NodeJS.ProcessEnv): string | undefined {
  const configured = typeof env.TAICHI_PRIVATE_CATALOG_URL === 'string'
    ? env.TAICHI_PRIVATE_CATALOG_URL.trim()
    : ''
  return configured === '' ? undefined : configured
}

function healthyGateway(body: unknown): boolean {
  return typeof body === 'object' && body !== null && 'ok' in body && body.ok === true
}

/** A local listener that is not the healthy account gateway must not capture the session. */
export async function localGatewayReady(localUrl: string, probe: GatewayUrlProbe = {}): Promise<boolean> {
  const fetchImpl = probe.fetchImpl ?? fetch
  const timeoutMs = probe.timeoutMs ?? LOCAL_GATEWAY_PROBE_MS
  const controller = new AbortController()
  const timer = setTimeout(() => { controller.abort() }, timeoutMs)
  try {
    const response = await fetchImpl(`${localUrl}/health`, {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: controller.signal,
    })
    if (!response.ok) return false
    return healthyGateway(await response.json())
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Explicit `TAICHI_GATEWAY_URL` wins. Otherwise both unpackaged and installed
 * launches use the local gateway when its health check succeeds, and the
 * production gateway when it does not.
 */
export async function resolveGatewayUrl(
  env: NodeJS.ProcessEnv = {},
  probe: GatewayUrlProbe = {},
): Promise<string> {
  const configured = configuredGatewayUrl(env)
  if (configured) return configured
  const localUrl = probe.localUrl ?? DEVELOPMENT_GATEWAY_URL
  const productionUrl = probe.productionUrl ?? PRODUCTION_GATEWAY_URL
  return (await localGatewayReady(localUrl, probe)) ? localUrl : productionUrl
}

/**
 * Explicit `TAICHI_PRIVATE_CATALOG_URL` wins. Otherwise the catalog URL follows
 * the same local-or-production gateway choice as `resolveGatewayUrl`.
 */
export async function resolvePrivateCatalogUrl(
  env: NodeJS.ProcessEnv = {},
  probe: GatewayUrlProbe = {},
): Promise<string> {
  const configured = configuredPrivateCatalogUrl(env)
  if (configured) return configured
  return privateCatalogUrlFromGateway(await resolveGatewayUrl(env, probe))
}
