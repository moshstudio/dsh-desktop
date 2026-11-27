/** tsdown define 会把 `process.env.TAICHI_PRIVATE_CATALOG_URL` 替换为字符串字面量，浏览器里不依赖 Node 的 process。 */
export function normalizePrivateCatalogUrl(raw: string): string | null {
  const value = raw.trim()
  return value === '' ? null : value
}

export function getPrivateCatalogUrl(): string | null {
  return normalizePrivateCatalogUrl(process.env.TAICHI_PRIVATE_CATALOG_URL ?? '')
}