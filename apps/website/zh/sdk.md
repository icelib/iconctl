# 服务端 SDK

使用 `@iconctl/core`，可以在 Node.js 服务、工作进程或现有任务系统中执行图标同步。运行环境需要 Node.js 22.13 或更高版本，并提供可写文件系统。Figma 凭据和 SDK 执行都放在服务端；浏览器负责提交任务，读取宿主应用提供的进度和错误。

```bash
pnpm add @iconctl/core
```

下文示例只依赖 `@iconctl/core`，无需安装 `iconctl` CLI，也不需要启动子进程。

## 配置与同步

在任务工作目录中创建由应用维护的 `iconctl.config.ts`：

```ts
import type { IconctlConfig } from '@iconctl/core'

export default {
  prefix: 'brand',
  sources: [
    {
      type: 'figma',
      file: 'https://www.figma.com/design/AbCdEf123456/Icons',
      pages: ['Icons'],
    },
  ],
  output: {
    json: 'generated/icons.json',
    preview: 'generated/preview.html',
  },
} satisfies IconctlConfig
```

仅类型导入适用于只安装 core 的服务。也可以从 `@iconctl/core` 导入 `defineConfig` 作为运行时辅助函数。加载配置会执行配置文件及其导入，因此应使用应用自己维护的可信配置。

```ts
import { loadConfig, serializeIconctlError, sync } from '@iconctl/core'

const cwd = '/srv/icon-jobs/brand'
const env = process.env
const controller = new AbortController()
const secrets = [
  env.FIGMA_TOKEN,
  env.FIGMA_CLIENT_ID,
  env.FIGMA_CLIENT_SECRET,
  env.FIGMA_REFRESH_TOKEN,
].filter((value): value is string => Boolean(value))

try {
  const config = await loadConfig({ cwd, configFile: 'iconctl.config.ts' })
  const result = await sync({
    cwd,
    config,
    env,
    signal: controller.signal,
    requestTimeoutMs: 30_000,
    oauthTimeoutMs: 15_000,
    onProgress(event) {
      console.info('icon-sync-progress', event)
    },
  })

  console.info({ complete: result.complete, processed: result.processed })
}
catch (error) {
  const diagnostic = serializeIconctlError(error, { secrets })
  console.error(JSON.stringify(diagnostic))
}

// 在宿主应用的取消处理器中调用：controller.abort()
```

`loadConfig` 和 `sync` 应使用同一个 `cwd`。来源、缓存和输出的相对路径都基于该目录，即使配置文件位于子目录中也是如此。`loadConfig` 返回解析后的配置，不会加载 `.env` 文件；通过 `env` 传入服务端需要的环境变量。对于内存中的配置，先调用 `resolveConfig(config)`，再传给 `sync`。

默认情况下，导入、处理或校验失败会抛出错误，保留已有产物。只有显式设置 `continueOnError: true` 才允许输出部分结果；发布前检查 `result.complete`、`result.issues` 和 `result.diff.deletionsReliable`。部分结果的删除判断不可靠，因此不报告删除项，也不更新变更日志。认证失败、来源不可读，以及 Figma 来源未成功导入任何有效图标时，仍会抛出错误。

## Figma 命名与预检

将 Figma 来源的 `naming.duplicates` 设为 `'suffix-node-id'`，可以分配唯一名称并在多次同步间保留节点归属。策略、自定义 `naming.transform` 及迁移行为见[稳定 Figma 名称](/zh/figma#重复图层的稳定名称)。纯命名辅助函数提供轻量入口，无需加载同步运行时：

```ts
import { defaultIconNameForNode, toIconName } from '@iconctl/core/naming'
```

使用 `preflightFigmaNaming`，可以在下载 SVG 前审核名称：

```ts
import { loadConfig, preflightFigmaNaming } from '@iconctl/core'

const cwd = '/srv/icon-jobs/brand'
const config = await loadConfig({ cwd })
const report = await preflightFigmaNaming({ cwd, config, env: process.env })

console.info({ complete: report.complete, publicNames: report.publicNames })
console.info(report.naming, report.issues)
```

`report.naming` 为每个 Figma 来源提供一份计划，包括节点到最终名称的映射、原始名称、基础名称、父级路径、Figma 链接和名称变化。`report.issues` 包含 error 或 warning 级别及冲突坐标；自动解决的重复名称是 warning，因此报告仍可完整。被拒绝的冲突节点没有最终名称。预检不写产物和命名 manifest，返回 `files: []`，但认证凭据和缓存仍可能更新。混合来源项目中只检查 Figma，`publicNames.deletionsReliable` 为 false。`sync({ ..., dryRun: true })` 还会执行 SVG 处理，并通过 `result.naming` 返回相同的计划。

启用名称保留后，成功同步会将 `.iconctl-names.json` 与产物原子提交；部分或失败同步不修改映射。根配置 `namingManifest` 可以指定相对于 `cwd` 的其他路径。请将该文件纳入版本管理。`sources` 的键是经过 JSON 编码的 `[fileKey, namespace]`，保留已有公共名称 `bell` 的最小映射示例为：

```json
{
  "version": 1,
  "sources": {
    "[\"AbCdEf123456\",\"\"]": {
      "fileKey": "AbCdEf123456",
      "namespace": "",
      "entries": {
        "34:1698": { "name": "bell", "baseName": "bell" }
      },
      "activeNodeIds": ["34:1698"]
    }
  }
}
```

只补入已核实的节点归属，生成的 `icons.json` 不记录原始 Figma 节点。manifest 修改应按公共 API 迁移审核。删除节点的条目仍保留名称，显式删除条目才会释放该映射。同一文件需要独立命名规则时，使用不同的 `naming.namespace`。

## 直接使用同步结果

服务端可以从同一次同步中取得合并集合和各区的 Iconify JSON。使用 `sourceIndex` 和 `regionId` 区分区域。不同目录中的集合可能使用相同的前缀。

```ts
import { loadConfig, sync } from '@iconctl/core'

const config = await loadConfig()
const result = await sync({ config, dryRun: true })
if (result.complete) {
  const { json, regionSnapshots = [], namingPolicy, namingManifest } = result
  for (const { sourceIndex, regionId, json: collection } of regionSnapshots) {
    console.info(sourceIndex, regionId, collection.prefix, Object.keys(collection.icons))
  }
  console.info(json.prefix, namingPolicy, Object.keys(namingManifest?.sources ?? {}))
}
```

同步、预演和缓存命中均可读取 `regionSnapshots`，空区域也会返回集合。每项包含 `json`、`sourceIndex`、`fileKey`、`regionId`、`prefix`、`count` 和绝对路径 `outputFile`。预演和缓存命中时 `files` 与 `removedFiles` 均为空数组。

`resolveFigmaNamingPolicy(config)`、预检和同步结果的 `namingPolicy` 采用相同规则。值为 `source`（跟随设计稿）、`preserve`（保留节点归属）或 `mixed`（两者并存）。没有 Figma 来源时策略为 `undefined`。每个来源的计划会给出实际的 `preserveNames`。只有完整结果才会提供 `namingManifest`，其中只包含本次保留名称的来源。全部跟随设计稿时该字段缺省。共享文件可能另有其他来源，避免用结果覆盖整个文件。

读取历史数据时，用 `validateFigmaNamingManifest(value)` 校验结构。格式错误会抛出 `FIGMA_NAMING_MANIFEST_INVALID`。对于完全由保留名称的 Figma 来源生成的快照，`reconcileFigmaNamingManifest(seed, json)` 会逐个核对图标和别名。归属唯一时返回 `{ complete: true, manifest }`，副本保留历史记录并更新活跃节点。否则返回 `{ complete: false, missing, ambiguous }`，便于调用方区分缺失和歧义。原始映射保持不变。

## 进度与宿主任务

`onProgress` 接收不可变的 `SyncProgressEvent`。阶段包括 `prepare`、`source`、`document`、`export-url`、`download`、`import`、`process`、`validate`、`export` 和 `complete`。事件包含 `timestamp`，并按情况提供来源坐标、图标名和 `completed` / `total`。

计数表示已结束的尝试，包括失败项。`source` 阶段按配置的来源数计数；Figma 加载阶段按当前 Figma 来源计数。`process` 和 `validate` 则按整个合并后的图标集计数，即使某条事件携带了该图标的来源坐标。这些计数不是全局成功数或整个任务的百分比。

回调按事件顺序调用，返回的 Promise **不会被等待**。异步写入可能乱序完成，也不会为同步过程提供背压。回调抛错或返回的 Promise 拒绝都不会使同步失败；宿主应用需要自行记录观察者的错误。异步发送可以接入自己的队列：

```ts
import type { SerializedIconctlError, SyncProgressEvent } from '@iconctl/core'
import { serializeIconctlError } from '@iconctl/core'

// 由宿主应用实现。
declare function enqueueProgress(event: SyncProgressEvent): Promise<void>
declare function reportProgressFailure(error: SerializedIconctlError): void

function onProgress(event: SyncProgressEvent): void {
  try {
    void enqueueProgress(event).catch((error) => {
      reportProgressFailure(serializeIconctlError(error))
    })
  }
  catch (error) {
    reportProgressFailure(serializeIconctlError(error))
  }
}
```

在宿主中限制队列内存、合并进度更新或控制写入并发，保持回调简短。即使进度发送失败，也应以 `sync()` Promise 的最终状态及返回结果判定任务结果。

core 不分配任务 ID，也不提供持久化任务记录、重试队列或浏览器订阅。宿主负责分配任务 ID、保存状态和脱敏诊断、控制访问权限，并决定重试与保留策略。写入同一输出路径的任务需要串行；不同项目并发时使用独立工作目录。宿主接受同步结果后再发布产物。详见[产物完整性](/zh/quick-start#同步完整性与取消)。

## 结构化错误

存储错误或通过 API 返回错误前，调用 `serializeIconctlError(error, { secrets })`。它返回包含 `name` 和 `message` 的普通 JSON，并保留已知的可选元数据：

| 字段 | 含义 |
| --- | --- |
| `code` | 机器可读分类，例如 `REQUEST_TIMEOUT`、`NETWORK_ERROR`、`FIGMA_HTTP_ERROR` 或 `ABORT_ERR` |
| `httpStatus` | 已知的服务商 HTTP 状态码 |
| `retryable`、`retryAfterMs` | 重试建议；是否重试、何时重试由宿主决定 |
| `sourceType`、`sourceIndex`、`operation` | 已知的来源与操作上下文 |
| `issues` | 图标级诊断，包含阶段、级别和可用的来源坐标；重复名称组还包括节点路径与建议名称 |
| `cause`、`errors` | 有数量与长度限制的嵌套原因和聚合错误 |
| `truncated` | 部分详情超过序列化上限 |

序列化器排除堆栈、请求/响应对象和任意额外属性，清理 ANSI 转义、控制字符及双向文本控制符，移除可识别的本地路径与堆栈帧，脱敏可识别的凭据和 URL 敏感参数，也处理编码后的参数名与嵌套签名 URL。

宿主可以显式注入环境和自定义规则。序列化器始终不会自动扫描 `process.env`。

```ts
import { formatIconctlError, serializeIconctlError } from '@iconctl/core'

const options = {
  secrets: [configuredToken],
  env: process.env,
  redactions: [/host_key_[\w-]+/g],
}
const diagnostic = serializeIconctlError(error, options)
const text = formatIconctlError(error, options)
```

| 选项 | 行为 |
| --- | --- |
| `secrets` | 移除原值、去首尾空白值、清理控制字符后的值及其 URL、表单编码和 Base64 形式 |
| `env` | 将键名匹配 `TOKEN`、`SECRET`、`PASSWORD`、`API_KEY`/`APIKEY`、`ACCESS_KEY`/`ACCESSKEY` 或 `CREDENTIAL` 的非空值视为秘密，忽略键名大小写 |
| `redactions` | 将全部匹配替换为 `[redacted]`，保留原生正则匹配标志并忽略 sticky 状态，不改变调用者的 `lastIndex` |

已知秘密先于自定义正则移除。宿主自行配置业务密钥格式。正则必须来自可信配置并保持简单、执行时间可控，同步 JavaScript 正则没有执行截止时间，复杂表达式可能阻塞进程。配置中的 getter 和重写的 RegExp 方法不会执行。

诊断继续遵循五层嵌套、32 个错误、50 条图标诊断、十个聚合子错误、16,000 个文本字符及每条消息最多 4,000 字符的上限。超过 64,000 字符的输入字符串直接省略，避免截断秘密。配置超限或正则条目无效时，错误文本会被省略。配置上限为 256 个显式秘密、2,048 个环境键、32 条正则、每条正则 4,096 字符，以及编码展开前共 64,000 个秘密字符。

`formatIconctlError()` 将已脱敏的消息、错误码、HTTP 状态、图标诊断、原因和聚合子错误格式化为最多 8,000 字符的纯文本。HTTP 响应映射、本地化消息和访问策略由宿主决定。请提供应用已知的全部凭据，包括自定义认证提供器持有的令牌。这些工具无法发现全部业务秘密或识别全部本地路径，API 应只输出允许公开的字段，界面按纯文本展示消息。

超时和限流可以由宿主按有次数上限的策略重试；凭据无效、缺少文件权限则需要修改配置。保存诊断和任务 ID，便于操作者定位失败阶段与来源。

## Figma 超时与取消

| 选项 | 默认值 | 作用范围 |
| --- | --- | --- |
| `requestTimeoutMs` | `30_000` 毫秒 | 每次 Figma API 或 SVG 下载请求，包含响应头和完整响应体 |
| `oauthTimeoutMs` | `15_000` 毫秒 | 每次 Figma OAuth token 或刷新请求，包含响应头和完整响应体 |
| `signal` | 未设置 | 调用者取消同步或诊断 |

超时值必须是有限的正整数。它们限定单次请求的时间，不是整个任务的总时限。OAuth 刷新共享时，`oauthTimeoutMs` 也独立限制每个 token 等待者的等待时间。共享传输使用已加入等待者中最晚的截止时间，后加入且等待更久的调用可以延长它。较短等待者的超时或取消不会截断其他等待者的刷新。同一身份在不同超时策略下仍共享最新的轮换凭据。这些是 SDK 选项，不表示 CLI 一定提供同名参数。远程 Iconify 来源仍遵循其单独说明的传输限制。

产物提交前取消会保留已有产物；提交开始后会完成本次提交。处理过程在同步图标操作之间检查取消。取消一个等待者不会取消其他任务共享的 OAuth 刷新；即使该等待者已收到取消错误，共享刷新仍可能完成，并保存更新后的本地凭据。PAT 不会自动续期。凭据优先级与授权设置见 [Figma 授权](/zh/figma#oauth-登录与自动续期)。

## 检查 Figma 凭据

`inspectFigmaAuth()` 会报告全部凭据来源，不输出 token 或凭据文件路径。默认仅进行本地读取，**不请求网络、不刷新、不写入**。它不会加载项目配置；来源配置有 PAT 时，需要将其作为 `token` 传入。

```ts
import { inspectFigmaAuth } from '@iconctl/core'

const offlineReport = await inspectFigmaAuth({ env: process.env })

// 显式请求网络，检查选中来源能否访问该文件。
const verifiedReport = await inspectFigmaAuth({
  env: process.env,
  verify: true,
  file: 'https://www.figma.com/design/AbCdEf123456/Icons',
  requestTimeoutMs: 30_000,
  oauthTimeoutMs: 15_000,
})
```

返回结构为 `{ source, sources }`。每个来源包含 `configured`、`selected`、`validity`、`expiresAt` 和可选的脱敏 `error`。选中优先级如下：

1. `config-token`：显式传入的 `token`。
2. `environment-token`：`FIGMA_TOKEN`。
3. `environment-oauth`：同时设置 `FIGMA_CLIENT_ID`、`FIGMA_CLIENT_SECRET`、`FIGMA_REFRESH_TOKEN`。
4. `local-oauth`：已保存的凭据。

没有配置凭据时，`source` 为 `none`。环境 OAuth 缺项且没有更高优先级 PAT 时，仍选中该无效来源，与正常认证的报错一致，不会静默回退。即使选中了其他来源，也会报告损坏的本地凭据文件。

| 有效性 | 含义 |
| --- | --- |
| `unknown` | 未检查，或检查无法确认凭据有效性；通过 `error` 区分文件访问、权限范围、限流和网络失败 |
| `valid` | 选中来源通过了本次网络检查 |
| `invalid` | 配置不完整、格式损坏，或凭据被明确拒绝 |
| `expired` | 已保存的本地 access token 过期 |

只有 `verify: true` 才请求网络，而且只检查选中来源。未传 `file` 时请求 `/v1/me`；传入 `file` 时通过 `depth=1` 发起最小文件请求。HTTP 401 标记为无效凭据；普通文件 HTTP 403 或 429 返回 `unknown` 并附带 HTTP 诊断，不能据此判定 token 无效。未选中来源不会进行网络验证，但本地可知的配置错误和过期状态仍会展示。

验证不会刷新本地 OAuth，包括已过期凭据，也不写入凭据或响应缓存。环境 OAuth 验证与正常同步共用同一身份的内存会话，在需要时刷新，并保留轮换后的凭据供后续同步使用。该会话未提供过期元数据，因此 `expiresAt` 仍为 `null`。刷新收到 HTTP 400、401 或 403 时标记为无效。网络刷新可能影响服务商当前生效的 token，因此跨进程共享授权的任务仍需协调。调用者取消时抛出 `IconctlAbortError`；其他检查失败放在选中来源的脱敏 `error` 中。宿主界面应将 `unknown` 与无效凭据区分展示。

## 服务端 OAuth 持久化

`createFigmaAuthProvider` 为环境 OAuth 提供可选的持久化轮换管理，继续遵循配置
Token、环境 Token、环境 OAuth、本地登录的认证优先级。默认 SDK 认证行为保持不变。

```ts
import { createFigmaAuthProvider, createFileFigmaCredentialStore, sync } from '@iconctl/core'

const provider = createFigmaAuthProvider({
  store: createFileFigmaCredentialStore({ directory: '/private/data/credentials/figma-oauth' }),
  env: process.env,
})
const status = await provider.inspect()
await sync({ config, figmaAuthProvider: provider })
await provider.refresh({ oauthTimeoutMs: 15_000 })
```

Provider 在创建时复制环境变量。环境 OAuth 必须完整提供 `FIGMA_CLIENT_ID`、
`FIGMA_CLIENT_SECRET`、`FIGMA_REFRESH_TOKEN`。身份标识是去除首尾空白后的三项值
组成数组，经 `JSON.stringify` 和 SHA-256 得出的哈希。每个身份使用版本 1 的
`<identity>.json` 文件，目录指向已有 `credentials/figma-oauth` 时可复用 Giga
服务端凭据。轮换后保留原始启动三元组，修改三元组会选择新身份。文件包含敏感
凭据，需要使用私有目录并保护备份。

`inspect()` 只读本地状态，不创建目录、不刷新、不访问 Figma。未联网验证的有效性
为 `unknown`。正常认证提前五分钟刷新过期凭据，收到被拒绝的访问 Token 后重新
刷新。`refresh()` 显式刷新选中的 OAuth 来源，PAT 保持不变，返回结果不包含凭据。

文件适配器复用跨进程锁、原子替换及 `0600` 文件权限。自定义
`FigmaCredentialStore` 实现 `read(identity)` 和 `update(identity, action)`。
适配器须在完整的读取、回调、持久化事务期间持有身份级跨进程锁，原子保存回调
结果后再返回，回调失败时保留原记录。Core 在同一适配器实例内合并并发刷新。
数据库加密、锁续期和备份策略由宿主负责。

可在 Provider 上配置取消和超时，也可通过 `provider(source, sourceIndex, options)`
传入单次策略。Provider 可直接交给 `sync` 和 `preflightFigmaNaming`，它们的请求
信号不会自动改变自定义 Provider 的策略。取消只结束当前调用方的等待，共享刷新
继续使用自己的截止时间，即使所有等待方取消，也会保存已经成功轮换的凭据。
超时不代表轮换已回滚，请通过同一存储重试。如果持久化失败，旧刷新 Token 可能
已被上游消耗，需要运维处理。

## 多集合快照

`createIconBundle(result)` 从完整同步结果创建独立的版本 1 快照，保存合并 JSON、
区域 JSON、`sourceIndex`、`fileKey`、`regionId` 和 `prefix`，保留空区域。
运行路径、数量和输出位置不会进入快照。不完整结果及数量不一致的区域快照会被
拒绝。宿主可使用自己的事务保存返回值。

```ts
import { createIconBundle, validateIconBundle, compareIconBundles, hashIconBundle } from '@iconctl/core'

const bundle = createIconBundle(result)
validateIconBundle(savedBundle)
const comparison = compareIconBundles(savedBundle, bundle)
const hash = hashIconBundle(bundle)
```

默认通用模式通过 `sourceIndex` 与 `regionId` 共同标识区域。不同集合可以复用
prefix，也允许区域包含被后续来源覆盖、处理结果不同的图标。`fileKey` 作为元数据
保留，文件发生变化时由 `fileKeyChanged` 报告。

为任一工具传入 `{ mode: 'strict' }` 可启用兼容 Giga 的严格归属校验。合并集合必须
非空，区域 prefix 必须唯一，每个合并图标或别名必须唯一归属一个区域，且最终渲染
一致。区域可以为空，历史上只有合并集合的快照也受支持。严格比较通过 prefix
识别集合，来源顺序变化不会产生迁移记录。通用比较通过来源与区域组合识别集合。

比较复用 Core 对别名、尺寸、变换和隐藏状态的解析，报告合并集合变化、每区变化、
包含空集合在内的集合增删，以及 `moves` 中移出和移入的集合标识。仅元数据变更
可以改变哈希，同时保持最终渲染比较结果不变。

哈希使用规范化 SHA-256，忽略每个集合顶层的 `lastModified`。通用哈希包含区域
身份及文件标识。严格哈希排除这些标识，采用 Giga 历史 `{ json, regions }` prefix
映射内容，没有区域时只对合并 JSON 计算哈希。对象键使用 `localeCompare` 排序，
数组保留顺序。哈希保留 JSON 表达方式，显式默认值和别名的不同写法可能产生不同
哈希，同时具有相同的最终渲染。输入仅接受有限数值的 JSON 数据，嵌套深度不超过
128 层。版本策略、发布说明、存储和发布事务由宿主负责。
