# 太极私有目录前端合并与签名安装 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 前端并行拉取官方 registry 与构建期注入的私有目录，合并展示；私有插件安装/更新携带单条 Ed25519 签名，Host 验签放行且不请求私有后端。

**Architecture:** 纯函数负责规范 JSON、验签与目录合并；`discovery-scan` 在官方 catalog 成功后追加私有源；安装/更新 POST 可选 `signedPlugin` 载荷，Host 用内置公钥验签后将该 `entry` 视为 curated 命中。未注入私有 URL 时行为与现状一致。

**Tech Stack:** TypeScript、Node `crypto`（Ed25519）、Vitest、`taichi-dshmarket` 客户端（tsdown `define` 注入 URL）

**Spec:** [docs/superpowers/specs/2026-11-27-taichi-signed-private-catalog-design.md](../specs/2026-11-27-taichi-signed-private-catalog-design.md)

## Global Constraints

- 提交说明用中文；两空格、单引号、无分号；`strict` / 无无解释 `any`。
- Host **不** fetch 私有目录 URL；不把私钥提交进生产资源。
- 冲突：`url`（大小写不敏感）或 `npm`（大小写不敏感）与官方重复 → 保留官方。
- 时钟 skew：`|now - bound|` 允许 **300_000 ms**；`expiresAt` 过期拒绝。
- 私有 URL 构建注入：`process.env.TAICHI_PRIVATE_CATALOG_URL` → tsdown `define` → 客户端常量；空则跳过私有源。
- 测试：`npm test -- test/<file>.test.ts`；改完按影响范围跑；勿声称未跑检查已通过。
- 改客户端源码后需 `npm run market:build`（或包内 build）使 `client/client.js` 与源一致（若仓库跟踪该产物）。

## File Structure

| 路径 | 职责 |
| --- | --- |
| `packages/taichi-dshmarket/src/private-catalog-canonical.ts` | 规范 JSON 序列化（稳定键序） |
| `packages/taichi-dshmarket/src/private-catalog-sign.ts` | 签名消息构造、验签、（仅测试）签发；时间窗 |
| `packages/taichi-dshmarket/src/private-catalog-public-key.ts` | 生产用 Ed25519 公钥（SPKI base64 常量；可先用测试钥占位并在注释标明须替换） |
| `packages/taichi-dshmarket/src/client/private-catalog-url.ts` | 注入后的私有目录 URL 读取 |
| `packages/taichi-dshmarket/src/client/private-catalog-merge.ts` | 解析私有 JSON、合并官方、抽出签名信封 Map |
| `packages/taichi-dshmarket/src/client/discovery-scan.ts` | `loadCatalog` 后合并私有源 |
| `packages/taichi-dshmarket/src/client/market-install.ts` | `doInstall` 附带 `signedPlugin` |
| `packages/taichi-dshmarket/src/client/market-operations.ts` | `doUpdate` 附带 `signedPlugin`（若有） |
| `packages/taichi-dshmarket/src/routes.ts` | install（及需要 catalog entry 的 update 分支）验签放行 |
| `packages/taichi-dshmarket/src/client/locales.ts` | 私有目录失败文案（zh/en/ja） |
| `packages/taichi-dshmarket/tsdown.config.ts` | `define` 注入 `TAICHI_PRIVATE_CATALOG_URL` |
| `test/private-catalog-sign.test.ts` | 规范 JSON / 验签 / 过期 / 篡改 |
| `test/private-catalog-merge.test.ts` | 合并与官方优先 |
| `test/private-catalog-install-resolve.test.ts` | `resolveCuratedEntry`：签名优先 / 无签名回落官方 |

---

### Task 1: 规范 JSON 与 Ed25519 验签

**Files:**
- Create: `packages/taichi-dshmarket/src/private-catalog-canonical.ts`
- Create: `packages/taichi-dshmarket/src/private-catalog-sign.ts`
- Create: `packages/taichi-dshmarket/src/private-catalog-public-key.ts`
- Create: `test/private-catalog-sign.test.ts`

**Interfaces:**
- Produces:
  - `canonicalJson(value: unknown): string`
  - `SignedPluginPayload`：`{ entry: RegistryPluginFields; issuedAt: string; expiresAt: string; signature: string }`
  - `PRIVATE_CATALOG_CLOCK_SKEW_MS = 300_000`
  - `buildSignMessage(payload: Omit<SignedPluginPayload, 'signature'>): string`（对 `{ entry, issuedAt, expiresAt }` 做 `canonicalJson`）
  - `verifySignedPlugin(payload: unknown, publicKeySpki: Buffer, nowMs?: number): { ok: true; entry: … } | { ok: false; reason: 'malformed' \| 'expired' \| 'not-yet-valid' \| 'bad-signature' }`
  - `signPluginForTests(…, privateKey): string`（仅测试文件可 import；生产代码不调用）
  - `TAICHI_PRIVATE_CATALOG_PUBLIC_KEY_SPKI_BASE64: string`

- [ ] **Step 1: Write the failing test**

```ts
import { generateKeyPairSync, createPrivateKey, createPublicKey } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { canonicalJson } from '../packages/taichi-dshmarket/src/private-catalog-canonical'
import {
  buildSignMessage,
  signPluginForTests,
  verifySignedPlugin,
  PRIVATE_CATALOG_CLOCK_SKEW_MS,
} from '../packages/taichi-dshmarket/src/private-catalog-sign'

describe('canonicalJson', () => {
  it('sorts object keys recursively and keeps array order', () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe('{"a":{"c":3,"d":2},"b":1}')
    expect(canonicalJson([2, 1])).toBe('[2,1]')
  })
})

describe('verifySignedPlugin', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const spki = createPublicKey(publicKey).export({ type: 'spki', format: 'der' }) as Buffer
  const entry = {
    name: 'taichi-dsh-official-doc',
    owner: 'taichi',
    url: 'https://github.com/example/taichi-dsh-official-doc',
    category: ['productivity'],
    description: { zh: '公文', en: 'Docs' },
    npm: 'taichi-dsh-official-doc',
    install: 'taichi-dsh-official-doc',
    version: '0.2.0',
    downloads: 1,
    added: '2026-11-27T00:00:00.000Z',
  }
  const issuedAt = '2026-11-27T05:00:00.000Z'
  const expiresAt = '2026-12-27T05:00:00.000Z'
  const now = Date.parse('2026-11-27T06:00:00.000Z')

  it('accepts a valid signature', () => {
    const signature = signPluginForTests({ entry, issuedAt, expiresAt }, privateKey)
    const result = verifySignedPlugin({ entry, issuedAt, expiresAt, signature }, spki, now)
    expect(result).toEqual({ ok: true, entry })
  })

  it('rejects tampered entry, expired, and bad signature', () => {
    const signature = signPluginForTests({ entry, issuedAt, expiresAt }, privateKey)
    expect(verifySignedPlugin({
      entry: { ...entry, npm: 'evil' }, issuedAt, expiresAt, signature,
    }, spki, now).ok).toBe(false)
    expect(verifySignedPlugin({
      entry, issuedAt, expiresAt: '2026-11-27T05:30:00.000Z', signature,
    }, spki, now).ok).toBe(false)
    expect(verifySignedPlugin({
      entry, issuedAt, expiresAt, signature: Buffer.alloc(64).toString('base64'),
    }, spki, now).reason).toBe('bad-signature')
  })

  it('allows clock skew on expiresAt boundary', () => {
    const signature = signPluginForTests({ entry, issuedAt, expiresAt }, privateKey)
    const justAfter = Date.parse(expiresAt) + PRIVATE_CATALOG_CLOCK_SKEW_MS
    expect(verifySignedPlugin({ entry, issuedAt, expiresAt, signature }, spki, justAfter).ok).toBe(true)
    expect(verifySignedPlugin({
      entry, issuedAt, expiresAt, signature,
    }, spki, justAfter + 1).ok).toBe(false)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- test/private-catalog-sign.test.ts`  
Expected: FAIL（模块不存在）

- [ ] **Step 3: Write minimal implementation**

`private-catalog-canonical.ts`：递归对普通对象 `Object.keys(...).sort()` 后序列化；`null`/number/boolean/string 用 `JSON.stringify`；数组保序。

`private-catalog-sign.ts`：
- `buildSignMessage` → `canonicalJson({ entry, issuedAt, expiresAt })`
- `verifySignedPlugin`：校验类型与 ISO 时间；`now > expiresAt + skew` → `expired`；`now < issuedAt - skew` → `not-yet-valid`；`crypto.verify(null, messageUtf8, publicKey, sigBuf)`（Ed25519）
- `signPluginForTests`：`crypto.sign(null, Buffer.from(message, 'utf8'), privateKey)` → base64

`private-catalog-public-key.ts`：导出 `TAICHI_PRIVATE_CATALOG_PUBLIC_KEY_SPKI_BASE64`。首轮可用测试生成的一对密钥中的**公钥**写入，并在文件头注释：生产替换为后端真实公钥；**私钥不得入库**。

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- test/private-catalog-sign.test.ts`  
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/taichi-dshmarket/src/private-catalog-canonical.ts \
  packages/taichi-dshmarket/src/private-catalog-sign.ts \
  packages/taichi-dshmarket/src/private-catalog-public-key.ts \
  test/private-catalog-sign.test.ts
git commit -m "$(cat <<'EOF'
feat(market): 私有目录 Ed25519 验签与规范 JSON

EOF
)"
```

---

### Task 2: Host 解析 curated 条目（签名或官方 registry）

**Files:**
- Create: `packages/taichi-dshmarket/src/private-catalog-resolve.ts`
- Create: `test/private-catalog-install-resolve.test.ts`
- Modify: `packages/taichi-dshmarket/src/routes.ts`（install 路由约 8876–8910；update 中依赖 `loadRegistry` 找 entry 且客户端可附带签名的路径）

**Interfaces:**
- Consumes: `verifySignedPlugin`, `TAICHI_PRIVATE_CATALOG_PUBLIC_KEY_SPKI_BASE64`, `RegistryPlugin`（`../registry.ts`）
- Produces:
  - `resolveCuratedPluginEntry(options: { url: string; signedPlugin?: unknown; officialPlugins: RegistryPlugin[] }): { ok: true; entry: RegistryPlugin; via: 'signed' \| 'official' } | { ok: false; error: string; status: 400 }`
  - 规则：若 `signedPlugin` 存在 → 必须验签成功且 `entry.url` 与请求 `url` 大小写不敏感相等，否则 400（**不**回落官方）；若无 `signedPlugin` → `officialPlugins.find(p => p.url.toLowerCase() === url.toLowerCase())`，找不到则 `plugin is not in the curated registry`

- [ ] **Step 1: Write the failing test**

```ts
import { generateKeyPairSync, createPublicKey } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { signPluginForTests } from '../packages/taichi-dshmarket/src/private-catalog-sign'
import { resolveCuratedPluginEntry } from '../packages/taichi-dshmarket/src/private-catalog-resolve'

// 测试内注入公钥：实现可用可选参数 publicKeySpki 覆盖默认常量，便于单测。
```

覆盖用例：
1. 无签名 + 官方有 url → `via: 'official'`
2. 无签名 + 官方无 → error 含 `curated registry`
3. 有效签名 + url 一致 → `via: 'signed'`（官方列表可为空）
4. 有效签名但 url 与 entry.url 不一致 → 400
5. 坏签名 → 400，且即使用官方同 url 也不回落

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- test/private-catalog-install-resolve.test.ts`  
Expected: FAIL

- [ ] **Step 3: Implement `resolveCuratedPluginEntry` and wire install route**

在 `routes.ts` install 的 `withMutationLock` 内，将：

```ts
const registry = await loadRegistry()
const entry = registry.plugins.find(p => p.url.toLowerCase() === url.toLowerCase())
if (entry === undefined) { … }
```

替换为：

```ts
const registry = await loadRegistry()
const bodySigned = (body as { signedPlugin?: unknown }).signedPlugin
const resolved = resolveCuratedPluginEntry({
  url,
  signedPlugin: bodySigned,
  officialPlugins: registry.plugins,
})
if (!resolved.ok) {
  logEvent('warn', 'install-rejected', resolved.error.slice(0, 160))
  sendJson(response, resolved.status, { error: resolved.error })
  return
}
const entry = resolved.entry
```

`readJsonBody` 的类型扩展加入 `signedPlugin?: unknown`。

**Update 路由：** 当 body 含 `signedPlugin` 且后续逻辑需要 catalog `entry`（例如 restore 找线上源）时，优先 `verifySignedPlugin` 得到 entry；普通已安装 npm 包的 `@latest` 重装路径保持不变。若 `doUpdate` 附带签名仅用于「目录命中」场景，在 restore 分支用同一 `resolveCuratedPluginEntry`（用 `entry.url` 或 name 匹配——实现时：restore 仍按现有 `findCatalogEntryForLocal`；若失败且有 `signedPlugin` 且 name/npm 匹配再采用签名 entry 的 `installTargetFor`）。

最小范围：本 Task **必须**完成 install；update 的签名分支若与 restore 纠缠过大，可在本 Task 只加「body 可带 signedPlugin 且在 `!restore` 的 npm 更新中忽略它」，并在 Task 5 补 restore/update 签名。计划默认：**Task 2 完成 install；Task 5 完成 update 附带与 Host 消费。**

- [ ] **Step 4: Run tests**

Run: `npm test -- test/private-catalog-install-resolve.test.ts test/private-catalog-sign.test.ts`  
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/taichi-dshmarket/src/private-catalog-resolve.ts \
  packages/taichi-dshmarket/src/routes.ts \
  test/private-catalog-install-resolve.test.ts
git commit -m "$(cat <<'EOF'
feat(market): 安装路由支持签名私有 curated 条目

EOF
)"
```

---

### Task 3: 客户端合并纯函数

**Files:**
- Create: `packages/taichi-dshmarket/src/client/private-catalog-merge.ts`
- Create: `test/private-catalog-merge.test.ts`

**Interfaces:**
- Produces:
  - `PrivateCatalogFile` 宽松解析结果
  - `mergeOfficialWithPrivate(official: Registry, privateBody: unknown): { registry: Registry; signatures: Map<string, SignedPluginPayload>; privateError: string | null }`
  - 每条私有项必须是签名信封（含 `entry` + 时间 + `signature`）；缺字段的条目跳过并计入 `privateError` 摘要或仅跳过（实现选：跳过坏条，全部坏则 `privateError` 非空但仍返回官方 plugins）
  - 合并后 `count = plugins.length`，`updated` 取 `max(official.updated, private.updated ?? official.updated)` 字符串比较或保留 official.updated 并在追加时不变——**固定为：保留 `official.updated` / `categories`，只扩展 `plugins` 并重算 `count`**（避免 discovery-scan 误判 generation；私有追加不触发「官方目录换代」逻辑误伤）

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from 'vitest'
import { mergeOfficialWithPrivate } from '../packages/taichi-dshmarket/src/client/private-catalog-merge'

const official = {
  updated: '2026-11-01',
  count: 1,
  categories: { productivity: { zh: '效率', en: 'Productivity' } },
  plugins: [{
    name: 'official-one',
    owner: 'o',
    url: 'https://github.com/o/official-one',
    category: 'productivity',
    npm: 'official-one',
  }],
}

describe('mergeOfficialWithPrivate', () => {
  it('appends private entries and prefers official on url/npm clash', () => {
    const privateBody = {
      updated: '2026-11-27',
      plugins: [
        {
          entry: {
            name: 'taichi-dsh-official-doc',
            owner: 't',
            url: 'https://github.com/t/taichi-dsh-official-doc',
            category: ['productivity'],
            npm: 'taichi-dsh-official-doc',
            install: 'taichi-dsh-official-doc',
            added: '2026-11-27T00:00:00.000Z',
          },
          issuedAt: '2026-11-27T05:00:00.000Z',
          expiresAt: '2026-12-27T05:00:00.000Z',
          signature: 'dGVzdA==',
        },
        {
          entry: {
            name: 'clash',
            owner: 't',
            url: 'https://github.com/o/official-one',
            category: ['productivity'],
            npm: 'other-name',
            install: 'x',
            added: '2026-11-27T00:00:00.000Z',
          },
          issuedAt: '2026-11-27T05:00:00.000Z',
          expiresAt: '2026-12-27T05:00:00.000Z',
          signature: 'dGVzdA==',
        },
      ],
    }
    const { registry, signatures } = mergeOfficialWithPrivate(official, privateBody)
    expect(registry.plugins.map(p => p.name)).toEqual(['official-one', 'taichi-dsh-official-doc'])
    expect(registry.count).toBe(2)
    expect(registry.updated).toBe('2026-11-01')
    expect(signatures.has('https://github.com/t/taichi-dsh-official-doc')).toBe(true)
    expect(signatures.has('https://github.com/o/official-one')).toBe(false)
  })

  it('returns official-only when private body is unusable', () => {
    const { registry, privateError } = mergeOfficialWithPrivate(official, null)
    expect(registry.plugins).toHaveLength(1)
    expect(privateError).not.toBeNull()
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- test/private-catalog-merge.test.ts`  
Expected: FAIL

- [ ] **Step 3: Implement merge**

注意：合并阶段**不验签**（验签在 Host）；客户端只要求信封字段齐全。`signatures` 的 key 为 `entry.url` 原串（安装时用 plugin.url 查找）。

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- test/private-catalog-merge.test.ts`  
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/taichi-dshmarket/src/client/private-catalog-merge.ts \
  test/private-catalog-merge.test.ts
git commit -m "$(cat <<'EOF'
feat(market): 官方与私有目录客户端合并

EOF
)"
```

---

### Task 4: 注入 URL、拉取私有目录、接入 discovery-scan

**Files:**
- Create: `packages/taichi-dshmarket/src/client/private-catalog-url.ts`
- Create: `packages/taichi-dshmarket/src/client/private-catalog-signatures.ts`（模块级 `Map` + `get/set/clear`，供 install 读取）
- Modify: `packages/taichi-dshmarket/tsdown.config.ts`（`define`）
- Modify: `packages/taichi-dshmarket/src/client/discovery-scan.ts`（`loadCatalog`）
- Modify: `packages/taichi-dshmarket/src/client/locales.ts`（`privateCatalogFail` 等 zh/en/ja）
- Modify: `packages/taichi-dshmarket/src/client/market-sync.ts` 或展示 `loadError` 旁路——私有失败**不得**覆盖官方成功；用独立状态 `privateCatalogWarning`（若改动面过大：仅 `console`/现有 toast 通道；优先在 Market 发现页加一条非阻断提示）。最小：locales 就绪 + discovery 内合并；UI 提示可在 `MarketTabs` 目录失败区旁增加 optional warning 字符串（从 sync ctx 传入）。若时间紧，本 Task 至少保证合并生效；warning UI 用 `setLoadError` **禁止**（会误伤官方）。可挂在 `discoveryScan` snapshot 的新字段。

**Interfaces:**
- Produces: `getPrivateCatalogUrl(): string | null`（trim 后空则 null）
- `define` 键名：`'process.env.TAICHI_PRIVATE_CATALOG_URL': JSON.stringify(process.env.TAICHI_PRIVATE_CATALOG_URL ?? '')`

- [ ] **Step 1: Add URL helper and tsdown define**

```ts
// private-catalog-url.ts
export function getPrivateCatalogUrl(): string | null {
  const raw = typeof process !== 'undefined' && process.env && typeof process.env.TAICHI_PRIVATE_CATALOG_URL === 'string'
    ? process.env.TAICHI_PRIVATE_CATALOG_URL
    : ''
  // tsdown define 会把 process.env.TAICHI_PRIVATE_CATALOG_URL 替换为字符串字面量
  const value = raw.trim()
  return value === '' ? null : value
}
```

在 `tsdown.config.ts` 的现有 `define` 中增加：

```ts
'process.env.TAICHI_PRIVATE_CATALOG_URL': JSON.stringify(process.env.TAICHI_PRIVATE_CATALOG_URL ?? ''),
```

- [ ] **Step 2: Wire discovery-scan loadCatalog**

在官方 `body.registry` 校验通过后：

```ts
let registry = body.registry
const privateUrl = getPrivateCatalogUrl()
if (privateUrl !== null) {
  try {
    const privateRes = await fetch(privateUrl, { cache: 'no-store' })
    if (privateRes.ok) {
      const privateBody = await privateRes.json()
      const merged = mergeOfficialWithPrivate(registry, privateBody)
      registry = merged.registry
      replacePrivateSignatures(merged.signatures)
    } else {
      clearPrivateSignatures()
      // 记录 warning，不 throw
    }
  } catch {
    clearPrivateSignatures()
    // 记录 warning，不 throw
  }
} else {
  clearPrivateSignatures()
}
this.setCatalog(registry, …)
```

注意 `catalogRequest` 世代：私有 fetch 期间若 request id 变化应 return superseded。

- [ ] **Step 3: Locales**

增加键（三语同批）：

- `privateCatalogFail`: 中文「私有插件目录暂时不可用，仍显示官方目录。」 / 英文对应 / 日文对应

- [ ] **Step 4: Manual/unit sanity**

Run: `npm test -- test/private-catalog-merge.test.ts test/private-catalog-sign.test.ts`  
Expected: PASS  

（discovery-scan 集成可用轻量测试 mock fetch；若过重可依赖后续手工验收，但至少 URL 空时无 fetch——可用对 `getPrivateCatalogUrl` 的单测。）

- [ ] **Step 5: Commit**

```bash
git add packages/taichi-dshmarket/src/client/private-catalog-url.ts \
  packages/taichi-dshmarket/src/client/private-catalog-signatures.ts \
  packages/taichi-dshmarket/src/client/discovery-scan.ts \
  packages/taichi-dshmarket/src/client/locales.ts \
  packages/taichi-dshmarket/tsdown.config.ts
git commit -m "$(cat <<'EOF'
feat(market): 前端拉取并合并构建注入的私有目录

EOF
)"
```

---

### Task 5: 安装/更新请求附带签名 + update Host 消费

**Files:**
- Modify: `packages/taichi-dshmarket/src/client/market-install.ts`（`doInstall` body）
- Modify: `packages/taichi-dshmarket/src/client/market-operations.ts`（`doUpdate` body）
- Modify: `packages/taichi-dshmarket/src/routes.ts`（update：当需要 catalog entry 且提供了 `signedPlugin` 时走验签）

**Interfaces:**
- Consumes: `getPrivateSignature(url: string): SignedPluginPayload | undefined`

- [ ] **Step 1: doInstall attaches signedPlugin**

```ts
body: JSON.stringify({
  url: plugin.url,
  ...(force ? { force: true } : {}),
  ...(version !== undefined ? { version } : {}),
  ...(statusRef.current.agentDrain && !preferReject ? { busyPolicy: 'drain' } : {}),
  ...(getPrivateSignature(plugin.url) !== undefined
    ? { signedPlugin: getPrivateSignature(plugin.url) }
    : {}),
}),
```

- [ ] **Step 2: doUpdate attaches signedPlugin when known**

在 `data.plugins`（或 signatures map）中按 `name`/`npm` 找到 url，再 `getPrivateSignature(url)`；写入 update POST body。无签名时行为不变。

- [ ] **Step 3: Host update**

在 update handler 解析 `signedPlugin`。当 `restore === true` 且官方 `findCatalogEntryForLocal` 失败时，若签名验签成功且 `entry.name === name || entry.npm === name`，使用该 entry 的 `installTargetFor` / `restoreTargetForLocal` 等价目标。非 restore 的 npm 更新不强制签名。

- [ ] **Step 4: Run related tests + rebuild client if required**

Run: `npm test -- test/private-catalog-sign.test.ts test/private-catalog-merge.test.ts test/private-catalog-install-resolve.test.ts`  
Run: `npm run market:build`（若根 package 有此脚本；否则 `npm run build --workspace`/进入包目录 build）  
Expected: 测试 PASS；client 产物更新（若仓库跟踪）

- [ ] **Step 5: Commit**

```bash
git add packages/taichi-dshmarket/src/client/market-install.ts \
  packages/taichi-dshmarket/src/client/market-operations.ts \
  packages/taichi-dshmarket/src/routes.ts \
  packages/taichi-dshmarket/client/client.js
git commit -m "$(cat <<'EOF'
feat(market): 私有插件安装与更新附带签名载荷

EOF
)"
```

（若 `client.js` 不在本次变更策略内跟踪，则不要 add；以仓库 `docs/source-build-contract.md` 与现有 market 惯例为准。）

---

### Task 6: 验收清单与文档锚点

**Files:**
- Modify: `docs/superpowers/specs/2026-11-27-taichi-signed-private-catalog-design.md`（状态行可注明「实现按 plan 推进」；或仅在 plan 勾选）
- 可选：在 `packages/taichi-dshmarket` README 或内部 HANDOFF **不**强求；后端签发说明用简短注释写在 `private-catalog-sign.ts` 文件头（消息格式 + 公钥轮换需发版）

- [ ] **Step 1: 对照 spec 验收标准逐条自测**

| # | 验收 | 如何验证 |
| --- | --- | --- |
| 1 | 注入 URL 后发现页有官方+私有 | 设 `TAICHI_PRIVATE_CATALOG_URL`，build client，本地 fixture HTTP 提供签名 JSON |
| 2 | 未注入看不到私有 | 空 env build |
| 3 | 推荐安装可出现 | 私有 `downloads` 足够且未安装 |
| 4 | 有效签名可安装 | POST install 带 signedPlugin |
| 5 | 篡改拒绝 | 改 entry.npm |
| 6 | 过期拒绝 | expiresAt 过去 |
| 7 | 私有后端断开官方仍可用 | 断网私有 URL |
| 8 | 未注入无私有请求 | 代理/日志 |
| 9 | 冲突官方优先 | merge 单测已覆盖 |
| 10 | 自动化测试 | 上述三个 test 文件 |

- [ ] **Step 2: typecheck 影响面**

Run: `npm run typecheck`  
Expected: PASS（或仅修复本改动引入的错误）

- [ ] **Step 3: Commit**（若有文档/注释 diff）

```bash
git add docs/superpowers/specs/2026-11-27-taichi-signed-private-catalog-design.md \
  packages/taichi-dshmarket/src/private-catalog-sign.ts
git commit -m "$(cat <<'EOF'
docs(market): 私有签名目录实现验收对照

EOF
)"
```

---

## Spec coverage（自检）

| Spec 要求 | Task |
| --- | --- |
| 前端双源合并、官方优先 | 3, 4 |
| 构建注入 URL | 4 |
| 单条 Ed25519 签名 | 1 |
| Host 不拉私有后端 | 2, 4（仅浏览器 fetch） |
| 安装验签放行 | 2, 5 |
| 更新带签名 / restore | 5 |
| 未注入回归 | 4, 6 |
| 降级文案 | 4 |
| 自动化测试 | 1–3, 6 |
| 私钥不入库 | 1（仅公钥常量） |

## 默认已定细节（来自开放问题）

- 规范 JSON：手写递归键排序（无新依赖）。
- 时钟 skew：300_000 ms。
- 公钥轮换：本轮单公钥；双公钥过渡窗不实现。
- 官方 registry 失败：不展示「仅私有」半屏。
- 注入变量名：`TAICHI_PRIVATE_CATALOG_URL`。
