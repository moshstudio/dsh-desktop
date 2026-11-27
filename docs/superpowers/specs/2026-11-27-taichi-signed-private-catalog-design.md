# 太极私有目录前端合并与签名安装设计

日期：2026-11-27  
状态：已实现（2026-11-27；构建时注入 `TAICHI_PRIVATE_CATALOG_URL`、单条 Ed25519 签名、Host 不拉私有后端；实现验收对照见下文「实现验收对照」）

## 背景

本软件内置 `taichi-dshmarket`，默认与官方 awesome 目录同源（`plugins.json` / `dsh-plugin-catalog`）。太极自有插件（例如 `taichi-dsh-official-doc`）不应向 `awesome-dsh-plugin` 提 PR，因此不会出现在公共目录；但需要在本软件发现页与「推荐安装」中可见，并支持一键安装与更新检查。

现有 `DSHM_REGISTRY_URL` 会**整表替换**官方源，无法「官方 + 私有」并存。定期把官方目录与私有条目合并成一份静态 JSON 需要运维同步，已否决。

用户约束：

- 你们后端**只存私有目录**。
- **Host 不拉取**私有后端，不做双源合并。
- **前端**拉取官方（经现有 Host registry）与私有 JSON，自行合并展示。
- 私有安装放行采用**后端对单条插件签名 + Host 内置公钥验签**（非产品白名单、非未签名信任前端）。

## 目标

1. 发现页同时展示官方 curated 插件与太极私有插件。
2. 私有目录 URL 在**构建时注入**；运行时前端直连私有后端（CORS）。
3. 官方插件安装/更新路径行为不变。
4. 私有插件安装/更新携带单条签名载荷；Host 验签通过后才按条目安装，不请求私有后端。
5. 不向官方 awesome 提收录 PR；公共 `dsh-plugin-catalog` 不出现太极私有条目。

## 非目标

- 不在 Host 侧合并或缓存私有 `plugins.json`。
- 不信任前端 POST 的未签名 entry。
- 不把签名私钥打进桌面安装包或仓库可公开路径。
- 本轮不实现「用户在设置里自定义任意私有源」。
- 不改社区 npm 包 `dshmarket`；只改本仓库 vendored 的 `taichi-dshmarket`（及必要的构建注入接缝）。
- 不把「推荐安装」改成人工精选列表；仍用现有 downloads 排序，私有条目通过目录字段参与排序。

## 方案选择

采用**前端双源展示 + Host 验签放行私有安装**：

| 路径 | 行为 |
| --- | --- |
| 官方目录 | 现有 `GET /taichi-dsh-market/registry`（Host `loadRegistry`） |
| 私有目录 | 浏览器 `GET ${TAICHI_PRIVATE_CATALOG_URL}`（构建注入） |
| 合并 | 仅客户端；冲突时官方优先 |
| 官方安装 | 现有 curated registry 校验 |
| 私有安装 | 请求附带签名包；Host 验签后将该 entry 视为可安装目标 |

否决：

- `DSHM_REGISTRY_URL` 指向合并 JSON：需定期同步官方，且 Host「拉一份」语义与「后端只存自己的」运维模型不符。
- Host 额外拉取 `DSHM_EXTRA_REGISTRY_URL`：违反「Host 不拉」。
- 前端合并后把未签名整表 POST 给 Host：拆掉门禁，不可接受。
- 产品硬编码包名白名单：加插件要发版；已选签名方案代替。

## 架构

### 组件

| 组件 | 职责 |
| --- | --- |
| 太极私有后端 | 托管私有 `plugins.json`（含每条 `signature`）；持有 Ed25519 私钥；开 CORS |
| 构建注入 | 将私有目录 URL（及如需要的公钥资源路径）写入客户端/Host 可读常量 |
| `taichi-dshmarket` 客户端 | 并行拉官方 registry + 私有 JSON；合并；安装私有时附带签名载荷 |
| `taichi-dshmarket` Host（`routes` / 安装校验） | 官方路径不变；识别签名载荷并验签；通过后按 entry 的 npm/tarball/github 安装 |
| Host 内置公钥 | 验签唯一信任根；与私钥分离 |

### 构建时注入

- 注入项至少包含：**私有目录绝对 URL**（HTTPS）。
- 注入方式对齐本仓库现有构建/产品常量习惯（例如编译期 define、生成 `*.generated.ts`、或桌面资源里的只读配置）；具体落点在实现计划中选定，但必须满足：
  - 开发与正式包可指向不同 URL；
  - 未注入或空字符串时：**不请求私有源**，市场行为与当前完全一致；
  - 不把私钥、后端管理 token 注入客户端。
- 公钥：随 `taichi-dshmarket`（或桌面 Host 侧）源码/资源提交**公钥**字节或 PEM；轮换公钥视为发版变更。

### 前端合并

1. 官方：`/taichi-dsh-market/registry` 成功 → 得到 `Registry`。
2. 若已注入私有 URL：`fetch` 私有 JSON；失败则记录可展示的降级状态，**官方列表仍可用**。
3. 校验私有响应形状：至少 `plugins` 为数组；单条需能映射为展示用 `RegistryPlugin` 字段，并携带签名信封（见下）。
4. 合并规则：
   - 以官方 `plugins` 为底；
   - 私有条目若 `url`（规范后）或 `npm`（大小写不敏感）与官方已有冲突 → **丢弃私有，保留官方**；
   - 否则追加私有条目，并在客户端侧标记来源（例如 `source: 'taichi-private'`），供安装时选择是否附带签名。
5. 「推荐安装」/分类/搜索均基于合并后列表；私有条目的 `downloads` / `added` 参与现有算法。

### 签名契约（按单条插件）

每条私有插件在目录中的形状（逻辑字段；JSON 键名实现时可与后端对齐，但语义固定）：

```json
{
  "entry": {
    "name": "taichi-dsh-official-doc",
    "owner": "…",
    "url": "https://github.com/…/taichi-dsh-official-doc",
    "category": ["productivity"],
    "description": { "zh": "…", "en": "…" },
    "npm": "taichi-dsh-official-doc",
    "install": "taichi-dsh-official-doc",
    "version": "0.2.0",
    "downloads": 99999,
    "added": "2026-11-27T00:00:00.000Z"
  },
  "issuedAt": "2026-11-27T05:00:00.000Z",
  "expiresAt": "2026-12-27T05:00:00.000Z",
  "signature": "<base64>"
}
```

- **算法**：Ed25519。
- **签名消息**：对 `entry` + `issuedAt` + `expiresAt` 的**规范 JSON**（UTF-8）字节签名。规范规则实现时固定并写测试：对象键排序稳定、无无关空白差异；`entry` 内字段集合与安装所用字段一致，防止「展示字段」与「安装字段」拆分伪造。
- **`expiresAt`**：过期拒绝安装/更新；后端负责在过期前重新签发目录。时钟以 Host 本机时间为准；允许小幅度 skew 的具体秒数在实现计划中给定（建议 ≤ 300s）。
- **`signature`**：对上述消息的 Ed25519 签名，标准 base64。
- 整份 `plugins.json` 可为 `{ "updated", "plugins": [ 签名信封… ] }`；**不对整表另签**（已选单条）。

展示层可将 `entry` 展平为与官方卡片相同的字段；签名信封保留在内存，随安装请求提交。

### Host 安装 / 更新放行

1. 请求若**无**签名载荷 → 完全走现有逻辑（必须在官方 `loadRegistry()` 中命中）。
2. 请求若**有**签名载荷：
   - 解析 `entry` / `issuedAt` / `expiresAt` / `signature`；
   - 校验时间窗；
   - 用内置公钥验签；
   - 失败 → `4xx`，明确原因（过期 / 签名无效 / 字段不完整），不回落为「信任 entry」；
   - 成功 → 将该 `entry` 视为本次操作的 curated 命中，按现有 `installTargetFor(entry)`（npm → tarball → github）安装或更新；
   - **不**因验签成功而去请求私有目录 URL。
3. 同源 POST、CSRF/Origin 等现有安装路由防护保持不变；签名只解决「不在官方 registry」的策展问题，不替代浏览器同源约束。
4. 更新：对已安装的私有包，若用户从市场点更新且条目仍带有效签名，走同一验签分支；npm 版本探测可继续用现有 packument 逻辑（不依赖私有后端）。

### 安全边界

| 威胁 | 缓解 |
| --- | --- |
| 恶意页面 POST 任意 npm 包 | 无有效签名则仍受官方 curated 门禁；签名需私钥 |
| 篡改 entry 字段 | 验签失败 |
| 重放旧目录 | `expiresAt` |
| 私有条目仿冒官方同名插件 | 合并时官方优先；安装官方包不走私有签名分支亦可 |
| 公钥被替换 | 需改 Desktop 构建/发版 |
| 私钥泄露 | 后端轮换密钥并发版换公钥；已签发未过期条目在轮换策略中作废（实现计划写清：仅新公钥或双公钥过渡窗） |

日志可记插件名、验签失败类别；不得记私钥或完整敏感配置。

## 错误与降级

| 情况 | 用户可见行为 |
| --- | --- |
| 未注入私有 URL | 与当前市场一致，仅官方 |
| 私有 fetch 失败 / CORS / 非 JSON | 官方可用；提示私有目录暂时不可用（文案走 locale） |
| 单条缺签名或字段不全 | 该条不进入可安装私有集合（可选择不展示或展示为不可装并说明） |
| 验签失败 / 过期 | 安装或更新失败，给出可理解原因 |
| 官方 registry 失败 | 现有失败 UI；若私有仍可用，实现计划决定是否「仅私有降级展示」（建议：官方失败时整页仍按现有失败处理，避免半套状态；私有可作后续增强） |

## 验收标准

1. 构建注入私有 URL 后，发现页同时出现官方插件与 `taichi-dsh-official-doc`（或 fixture 私有条目）。
2. 不向 awesome 收录时，公共官方目录与未注入本构建的环境看不到该私有插件。
3. 私有条目在 downloads 足够且未安装时，可出现在「推荐安装」。
4. 有效签名可一键安装；安装后活动栏等插件契约仍由插件自身满足（本设计只保证市场通道）。
5. 篡改 `entry` 任意安装相关字段 → Host 拒绝。
6. `expiresAt` 已过期 → Host 拒绝。
7. 切断私有后端：官方发现/安装仍可用。
8. 未注入 URL 的构建：无额外私有请求，行为回归当前。
9. 官方与私有同 `url`/`npm`：界面与安装均以官方为准。
10. 自动化测试覆盖：规范 JSON 签名往返、过期、篡改、无签名回落官方门禁；客户端合并去重与官方优先。

### 实现验收对照

自动化：`npx vitest run test/private-catalog-url.test.ts test/private-catalog-merge.test.ts test/private-catalog-install-resolve.test.ts test/private-catalog-sign.test.ts`（四文件）。

| # | 验收项 | 自动化 | 手工 / fixture |
| --- | --- | --- | --- |
| 1 | 注入 URL 后发现页官方+私有 | `private-catalog-url.test.ts`（读 env）；`private-catalog-merge.test.ts`（合并列表） | build client + 本地 HTTP 提供签名 JSON，浏览器看发现页 |
| 2 | 未注入看不到私有 | `getPrivateCatalogUrl` → null | 空 env build，UI 无私有条目 |
| 3 | 推荐安装可出现 | — | 私有 `downloads` 足够且未安装时看推荐区 |
| 4 | 有效签名可安装 | `private-catalog-install-resolve.test.ts`（验签放行） | POST install 带 `signedPlugin` 端到端 |
| 5 | 篡改拒绝 | `verifySignedPlugin` / `resolveCuratedPluginEntry` | — |
| 6 | 过期拒绝 | `verifySignedPlugin`（含 skew 边界） | — |
| 7 | 私有后端断开官方仍可用 | `mergeOfficialWithPrivate`（`null` 私有体） | 断网私有 URL，官方仍可浏览 |
| 8 | 未注入无私有请求 | env 单测间接覆盖 | 代理/网络日志确认无 fetch |
| 9 | 冲突官方优先 | `private-catalog-merge.test.ts`（url/npm 冲突） | — |
| 10 | 自动化测试 | 上列四文件 | — |

## 测试要点

- Host：验签单元测试（固定测试密钥对，不提交私钥到生产资源路径；测试密钥仅用于 fixture）。
- 客户端：合并纯函数测试（官方优先、私有追加、缺 URL 跳过）。
- 路由：带签名安装成功 / 坏签名失败（可与现有 market 路由测试风格对齐）。
- 不将「真实私有后端联调」作为合并 CI 的硬门槛；用 fixture HTTP 或注入测试 URL。

## 实现顺序（概要）

1. 冻结签名消息格式与测试向量。
2. Host 验签模块 + 安装/更新分支。
3. 客户端私有 fetch、合并、安装带签名。
4. 构建注入接缝与 locale 降级文案。
5. 回归：无注入、官方-only、双源、坏签名、过期。

详细任务拆分在批准本 spec 后的 implementation plan 中编写。

## 开放问题（实现计划前可默认）

以下已在对话中关闭：URL 构建注入、单条签名、Host 不拉、方案批准。

实现计划阶段再定的细节（不阻碍本 spec）：

- 规范 JSON 的精确算法选型（手写 key-sort vs 既有库，需符合仓库依赖政策）。
- 时钟 skew 秒数、默认 `expiresAt` 时长（后端策略）。
- 公钥轮换是否支持双公钥过渡窗。
- 官方 registry 失败时是否展示「仅私有」半屏（默认：否）。
- 构建注入的具体文件路径与 CI 密钥/URL 变量名。
