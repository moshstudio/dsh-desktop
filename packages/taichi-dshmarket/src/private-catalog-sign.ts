/**
 * 私有插件 Ed25519 验签（Host）。
 * 待签消息：`canonicalJson({ entry, issuedAt, expiresAt })` 的 UTF-8；`signature` 为对应字节的 base64。
 * 生产签发在后端完成；内置公钥 SPKI 轮换需发新版 Desktop。
 */
import { createPublicKey, sign, verify, type KeyObject } from 'node:crypto'
import { canonicalJson } from './private-catalog-canonical.ts'
import type { RegistryPlugin } from './registry.ts'

export type RegistryPluginFields = RegistryPlugin

export interface SignedPluginPayload {
  entry: RegistryPluginFields
  issuedAt: string
  expiresAt: string
  signature: string
}

export const PRIVATE_CATALOG_CLOCK_SKEW_MS = 300_000

export type VerifySignedPluginFailureReason =
  | 'malformed'
  | 'expired'
  | 'not-yet-valid'
  | 'bad-signature'

export type VerifySignedPluginResult =
  | { ok: true, entry: RegistryPluginFields }
  | { ok: false, reason: VerifySignedPluginFailureReason }

export function buildSignMessage(payload: Omit<SignedPluginPayload, 'signature'>): string {
  return canonicalJson({
    entry: payload.entry,
    issuedAt: payload.issuedAt,
    expiresAt: payload.expiresAt,
  })
}

/** 仅测试使用；生产签发由后端完成。 */
export function signPluginForTests(
  payload: Omit<SignedPluginPayload, 'signature'>,
  privateKey: KeyObject,
): string {
  const message = buildSignMessage(payload)
  return sign(null, Buffer.from(message, 'utf8'), privateKey).toString('base64')
}

function parseIsoMs(value: unknown): number | null {
  if (typeof value !== 'string') return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : null
}

function isRegistryPluginFields(value: unknown): value is RegistryPluginFields {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  if (typeof record.name !== 'string') return false
  if (typeof record.owner !== 'string') return false
  if (typeof record.url !== 'string') return false
  if (typeof record.install !== 'string') return false
  if (typeof record.added !== 'string') return false
  if (typeof record.description !== 'object' || record.description === null) return false
  const category = record.category
  if (typeof category === 'string') return true
  if (Array.isArray(category) && category.every(item => typeof item === 'string')) return true
  return false
}

function isSignedPluginPayload(value: unknown): value is SignedPluginPayload {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  if (!isRegistryPluginFields(record.entry)) return false
  if (typeof record.issuedAt !== 'string') return false
  if (typeof record.expiresAt !== 'string') return false
  if (typeof record.signature !== 'string') return false
  return true
}

export function verifySignedPlugin(
  payload: unknown,
  publicKeySpki: Buffer,
  nowMs: number = Date.now(),
): VerifySignedPluginResult {
  if (!isSignedPluginPayload(payload)) {
    return { ok: false, reason: 'malformed' }
  }

  const issuedMs = parseIsoMs(payload.issuedAt)
  const expiresMs = parseIsoMs(payload.expiresAt)
  if (issuedMs === null || expiresMs === null) {
    return { ok: false, reason: 'malformed' }
  }

  if (nowMs > expiresMs + PRIVATE_CATALOG_CLOCK_SKEW_MS) {
    return { ok: false, reason: 'expired' }
  }
  if (nowMs < issuedMs - PRIVATE_CATALOG_CLOCK_SKEW_MS) {
    return { ok: false, reason: 'not-yet-valid' }
  }

  let signature: Buffer
  try {
    signature = Buffer.from(payload.signature, 'base64')
  } catch {
    return { ok: false, reason: 'malformed' }
  }

  const message = buildSignMessage({
    entry: payload.entry,
    issuedAt: payload.issuedAt,
    expiresAt: payload.expiresAt,
  })
  const messageUtf8 = Buffer.from(message, 'utf8')
  const publicKey = createPublicKey({ key: publicKeySpki, format: 'der', type: 'spki' })

  const valid = verify(null, messageUtf8, publicKey, signature)
  if (!valid) {
    return { ok: false, reason: 'bad-signature' }
  }

  return { ok: true, entry: payload.entry }
}