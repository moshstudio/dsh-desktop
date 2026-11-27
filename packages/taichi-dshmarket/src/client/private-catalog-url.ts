export function getPrivateCatalogUrl(): string | null {
  const raw = typeof process !== 'undefined' && process.env && typeof process.env.TAICHI_PRIVATE_CATALOG_URL === 'string'
    ? process.env.TAICHI_PRIVATE_CATALOG_URL
    : ''
  const value = raw.trim()
  return value === '' ? null : value
}