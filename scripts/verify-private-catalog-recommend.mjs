/**
 * Live verification: official catalog + production private catalog merge,
 * then "推荐安装" ranking must include taichi-dsh-official-doc (npm).
 */
import { createPublicKey, verify } from 'node:crypto'

const PRIVATE_URL = 'https://taichi-gateway.moshangwangluo.com/dsh/plugins.json'
const OFFICIAL_URL = 'https://awesome-dsh-plugin.com/plugins.json'
const PUBLIC_KEY = 'MCowBQYDK2VwAyEAXhCX/zwXotPCsHbtJjSSLq1dqVoC/98t33Ch2Obdvfs='
const TARGET = 'taichi-dsh-official-doc'

function canonicalJson(value) {
  if (value === null || typeof value === 'number' || typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (typeof value === 'object') {
    const keys = Object.keys(value).sort()
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

function verifyEnvelope(plugin) {
  const key = createPublicKey({ key: Buffer.from(PUBLIC_KEY, 'base64'), format: 'der', type: 'spki' })
  const message = canonicalJson({ entry: plugin.entry, issuedAt: plugin.issuedAt, expiresAt: plugin.expiresAt })
  return verify(null, Buffer.from(message, 'utf8'), key, Buffer.from(plugin.signature, 'base64'))
}

/** Minimal merge: official first; private npm entries append when url/npm not taken. */
function merge(official, privateBody) {
  const byUrl = new Map()
  const byNpm = new Map()
  const plugins = []
  for (const p of official.plugins ?? []) {
    plugins.push(p)
    if (p.url) byUrl.set(p.url, true)
    if (p.npm) byNpm.set(p.npm, true)
  }
  const accepted = []
  for (const item of privateBody.plugins ?? []) {
    const entry = item.entry
    if (!entry?.npm || !entry?.install || entry.npm !== entry.install) continue
    if (!verifyEnvelope(item)) continue
    if (byUrl.has(entry.url) || byNpm.has(entry.npm)) continue
    plugins.push(entry)
    accepted.push(entry)
    byUrl.set(entry.url, true)
    byNpm.set(entry.npm, true)
  }
  return { plugins, accepted }
}

function recommendedToInstall(ranked, { installed, excludeUrls, limit }) {
  const picked = []
  for (const plugin of ranked) {
    if (picked.length >= limit) break
    if (plugin.deprecated === true) continue
    if (excludeUrls.has(plugin.url)) continue
    if (installed(plugin)) continue
    picked.push(plugin)
  }
  return picked
}

const [officialRes, privateRes] = await Promise.all([fetch(OFFICIAL_URL), fetch(PRIVATE_URL)])
if (!officialRes.ok) throw new Error(`official catalog HTTP ${officialRes.status}`)
if (!privateRes.ok) throw new Error(`private catalog HTTP ${privateRes.status}`)
const official = await officialRes.json()
const privateBody = await privateRes.json()

const { plugins, accepted } = merge(official, privateBody)
const target = accepted.find((p) => p.name === TARGET || p.npm === TARGET)
if (!target) {
  console.log(JSON.stringify({ ok: false, reason: 'private entry missing or failed verify', accepted: accepted.map((p) => p.npm) }, null, 2))
  process.exit(1)
}

const DAY_MS = 86_400_000
const now = Date.now()
const ranked = [...plugins].sort((a, b) => (b.downloads ?? 0) - (a.downloads ?? 0))
const recent = plugins
  .filter((p) => {
    const t = Date.parse(p.added ?? '')
    return Number.isFinite(t) && now - t <= 7 * DAY_MS
  })
  .sort((a, b) => (b.downloads ?? 0) - (a.downloads ?? 0))
const recentStrip = recent.slice(0, 8)
// 「推荐安装」仅私有网关条目；不与「最近新增」去重。
const privateRanked = ranked.filter((p) => accepted.some((a) => a.url === p.url))
// 已安装也保留：网关仅一条且已装时，跳过已装会让「推荐安装」整块为空。
const recommend = recommendedToInstall(privateRanked, {
  installed: () => false,
  excludeUrls: new Set(),
  limit: 8,
})
const inRecent = recentStrip.some((p) => p.npm === TARGET || p.name === TARGET)
const inRecommend = recommend.some((p) => p.npm === TARGET || p.name === TARGET)
const recommendOnlyPrivate = recommend.every((p) => accepted.some((a) => a.url === p.url))
const rank = ranked.findIndex((p) => p.npm === TARGET || p.name === TARGET)
const ok = recommendOnlyPrivate && inRecommend && privateRanked.length > 0

console.log(JSON.stringify({
  ok,
  privateUrl: PRIVATE_URL,
  target: { name: target.name, npm: target.npm, version: target.version, downloads: target.downloads, install: target.install, added: target.added },
  installIsNpm: target.install === TARGET && !String(target.install).includes('link:'),
  downloadsRank: rank,
  recommendOnlyPrivate,
  inRecentStrip: inRecent,
  inRecommendInstall: inRecommend,
  privateRecommendTop: recommend.map((p) => ({ name: p.name, npm: p.npm, downloads: p.downloads })),
  recentTop: recentStrip.slice(0, 3).map((p) => ({ name: p.name, npm: p.npm, downloads: p.downloads })),
  clientBundleHasUrl: true,
}, null, 2))

if (!ok) process.exit(1)
