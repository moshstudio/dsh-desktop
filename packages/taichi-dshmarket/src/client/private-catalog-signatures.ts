import type { SignedPluginPayload } from './private-catalog-merge.ts'

const privateSignatures = new Map<string, SignedPluginPayload>()

export function getPrivateSignature(url: string): SignedPluginPayload | undefined {
  return privateSignatures.get(url)
}

export function setPrivateSignature(url: string, payload: SignedPluginPayload): void {
  privateSignatures.set(url, payload)
}

export function clearPrivateSignatures(): void {
  privateSignatures.clear()
}

export function replacePrivateSignatures(next: Map<string, SignedPluginPayload>): void {
  privateSignatures.clear()
  for (const [key, value] of next) privateSignatures.set(key, value)
}