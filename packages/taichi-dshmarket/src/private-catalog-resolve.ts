import { TAICHI_PRIVATE_CATALOG_PUBLIC_KEY_SPKI_BASE64 } from './private-catalog-public-key.ts'
import { verifySignedPlugin } from './private-catalog-sign.ts'
import type { RegistryPlugin } from './registry.ts'

export type ResolveCuratedPluginEntryOptions = {
  url: string
  signedPlugin?: unknown
  officialPlugins: RegistryPlugin[]
  /** 单测注入公钥；省略则用生产常量。 */
  publicKeySpki?: Buffer
  nowMs?: number
}

export type ResolveCuratedPluginEntryResult =
  | { ok: true, entry: RegistryPlugin, via: 'signed' | 'official' }
  | { ok: false, error: string, status: 400 }

function defaultPublicKeySpki(): Buffer {
  return Buffer.from(TAICHI_PRIVATE_CATALOG_PUBLIC_KEY_SPKI_BASE64, 'base64')
}

export function resolveCuratedPluginEntry(
  options: ResolveCuratedPluginEntryOptions,
): ResolveCuratedPluginEntryResult {
  const { url, signedPlugin, officialPlugins } = options
  const publicKeySpki = options.publicKeySpki ?? defaultPublicKeySpki()
  const nowMs = options.nowMs ?? Date.now()

  if (signedPlugin !== undefined) {
    const verified = verifySignedPlugin(signedPlugin, publicKeySpki, nowMs)
    if (!verified.ok) {
      return { ok: false, error: `signed plugin verification failed: ${verified.reason}`, status: 400 }
    }
    if (verified.entry.url.toLowerCase() !== url.toLowerCase()) {
      return { ok: false, error: 'signed plugin url does not match request', status: 400 }
    }
    return { ok: true, entry: verified.entry, via: 'signed' }
  }

  const entry = officialPlugins.find(p => p.url.toLowerCase() === url.toLowerCase())
  if (entry === undefined) {
    return { ok: false, error: 'plugin is not in the curated registry', status: 400 }
  }
  return { ok: true, entry, via: 'official' }
}