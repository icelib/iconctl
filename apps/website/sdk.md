# Server-side SDK

Use `@iconctl/core` to run icon synchronization inside a Node.js service, worker process or existing job runner. It requires Node.js 22.13 or newer and access to a writable filesystem. Keep Figma credentials and SDK execution on the server; the browser can submit a job and read the host's progress and error responses.

```bash
pnpm add @iconctl/core
```

The examples below depend only on `@iconctl/core`. They do not require the `iconctl` CLI package or a child process.

## Configure and run

Create a trusted `iconctl.config.ts` in the job's working directory:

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

The type-only import works in a service that installs only core. `defineConfig` is also exported by `@iconctl/core` if you prefer a runtime helper. Configuration loading executes the config and its imports, so load application-owned configuration.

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

// In the host's cancellation handler: controller.abort()
```

Use the same `cwd` for `loadConfig` and `sync`: relative source, cache and output paths resolve from that directory, including when the config is in a subdirectory. `loadConfig` returns a resolved configuration and does not load `.env` files; supply the intended server environment through `env`. For configuration already held in memory, call `resolveConfig(config)` before `sync`.

By default, import, processing and validation failures reject without replacing existing outputs. `continueOnError: true` explicitly permits partial output; inspect `result.complete`, `result.issues` and `result.diff.deletionsReliable` before publishing. A partial result has unreliable deletions, does not report removals and skips changelog updates. Authentication failures, unreadable sources and a Figma source with no valid imported icons still reject.

## Figma naming and preflight

Set a Figma source's `naming.duplicates` to `'suffix-node-id'` to allocate unique names and preserve node ownership across syncs. See [stable Figma names](/figma#stable-names-for-duplicate-layers) for the policy, custom `naming.transform` and migration behavior. Pure naming helpers are available through a lightweight entry point without loading the sync runtime:

```ts
import { defaultIconNameForNode, toIconName } from '@iconctl/core/naming'
```

Use `preflightFigmaNaming` to review names before downloading SVGs:

```ts
import { loadConfig, preflightFigmaNaming } from '@iconctl/core'

const cwd = '/srv/icon-jobs/brand'
const config = await loadConfig({ cwd })
const report = await preflightFigmaNaming({ cwd, config, env: process.env })

console.info({ complete: report.complete, publicNames: report.publicNames })
console.info(report.naming, report.issues)
```

`report.naming` contains one plan per Figma source, with final node-to-name mappings, original and base names, parent paths, Figma links and name changes. `report.issues` includes error or warning severity and collision coordinates; automatically resolved duplicates are warnings, so the report can remain complete. A rejected duplicate has no assigned final name. Preflight writes no outputs or naming manifest and returns `files: []`; authentication and caches may still update. In mixed-source projects, only Figma is inspected and `publicNames.deletionsReliable` remains false. `sync({ ..., dryRun: true })` runs SVG processing too and exposes the same plans in `result.naming`.

With name preservation enabled, successful syncs atomically commit `.iconctl-names.json` together with outputs; partial or failed syncs do not change its assignments. Configure root `namingManifest` to change its path relative to `cwd`. Keep this file in version control. Each `sources` key is the JSON-encoded `[fileKey, namespace]` pair; a minimal seed preserving an existing public `bell` name is:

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

Seed only verified node ownership: generated `icons.json` does not record the original Figma node. Review manifest edits as public API migrations. Entries for deleted nodes remain reserved; removing an entry explicitly releases that assignment. Set different `naming.namespace` values when the same file needs independent naming rules.

## Using sync results directly

A service can use the merged collection and regional Iconify JSON from the same sync. Identify each region by `sourceIndex` and `regionId`. Collections in different directories may share a prefix.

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

`regionSnapshots` includes empty collections and works for writes, dry runs and cache hits. Each entry contains `json`, `sourceIndex`, `fileKey`, `regionId`, `prefix`, `count` and the absolute `outputFile`. Dry runs and cache hits return empty `files` and `removedFiles` arrays for Figma jobs.

`resolveFigmaNamingPolicy(config)` and the `namingPolicy` in preflight and sync results use the same rules. The values are `source` for current layer names, `preserve` for saved ownership, `mixed` for both, and `undefined` without Figma sources. Each plan reports its effective `preserveNames`. Complete results expose `namingManifest` only for the sources preserving names in this run. Source-only results omit it. A shared file can contain other sources, so avoid overwriting it with this scoped result.

Use `validateFigmaNamingManifest(value)` to check stored data. Invalid input throws `FIGMA_NAMING_MANIFEST_INVALID`. For snapshots entirely owned by name-preserving Figma sources, `reconcileFigmaNamingManifest(seed, json)` checks every icon and alias. Unique ownership returns `{ complete: true, manifest }` with refreshed active nodes and all historical entries. Otherwise it returns `{ complete: false, missing, ambiguous }` for review. The seed stays unchanged.

## Progress and host jobs

`onProgress` receives immutable `SyncProgressEvent` objects. Stages include `prepare`, `source`, `document`, `export-url`, `download`, `import`, `process`, `validate`, `export` and `complete`. Events include `timestamp` and may include source coordinates, an icon name, and `completed` / `total`.

Counts describe finished attempts, including failures. The `source` stage counts configured sources, and Figma loading stages count work within that Figma source. `process` and `validate` count the entire merged icon collection, even when an individual event includes that icon's source coordinates. These counts are not an overall success count or global job percentage.

Callbacks are invoked in event order. Returned promises are **not awaited**, so asynchronous writes may finish in a different order and do not apply backpressure. A thrown exception or rejected callback promise does not fail the sync; the host must report its own observer failures. For asynchronous delivery, adapt your own queue:

```ts
import type { SerializedIconctlError, SyncProgressEvent } from '@iconctl/core'
import { serializeIconctlError } from '@iconctl/core'

// Implement these in the host application.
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

Bound queue memory, coalesce progress updates or limit write concurrency in the host. Keep the callback short. Treat the settled `sync()` promise and its result as the authoritative job outcome, even when progress delivery fails.

Core does not create job IDs, durable job records, a retry queue or browser subscriptions. The host assigns the job ID, persists its state and sanitized diagnostics, authorizes access, and chooses retry and retention policies. Serialize jobs targeting the same output paths; use independent working directories for concurrent projects. Publish generated artifacts only after the host accepts the result. See [output integrity](/quick-start#sync-integrity-and-cancellation).

## Structured errors

Call `serializeIconctlError(error, { secrets })` before storing an error or sending it through an API. It produces plain JSON with `name` and `message`, plus known optional metadata:

| Field | Meaning |
| --- | --- |
| `code` | Machine-readable classification, such as `REQUEST_TIMEOUT`, `NETWORK_ERROR`, `FIGMA_HTTP_ERROR` or `ABORT_ERR` |
| `httpStatus` | Provider HTTP status when known |
| `retryable`, `retryAfterMs` | Retry guidance; the host decides whether and when to retry |
| `sourceType`, `sourceIndex`, `operation` | Known source and operation context |
| `issues` | Per-icon diagnostics with stage, severity and available source coordinates; duplicate groups also include node paths and suggested names |
| `cause`, `errors` | Bounded nested causes and aggregate errors |
| `truncated` | Some details exceeded the serializer's limits |

The serializer excludes stacks, request/response objects and arbitrary properties.
It cleans ANSI escapes, control characters and bidirectional text controls, strips
recognized local paths and stack frames, and redacts recognized credentials and
sensitive URL parameters, including encoded keys and nested signed URLs.

Hosts can supply their own redaction configuration. Environment injection is
explicit and the serializer never scans ambient `process.env`.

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

| Option | Behavior |
| --- | --- |
| `secrets` | Removes literal and trimmed secrets, their cleaned-control forms, URL/form encodings and Base64 forms |
| `env` | Treats non-empty values under keys matching `TOKEN`, `SECRET`, `PASSWORD`, `API_KEY`/`APIKEY`, `ACCESS_KEY`/`ACCESSKEY` or `CREDENTIAL` as secrets, case-insensitively |
| `redactions` | Replaces every match with `[redacted]`, preserving native regex matching flags except sticky state and leaving caller `lastIndex` unchanged |

Known secrets are removed before host regex rules. Host-specific key patterns stay
in the host. Use trusted, simple, bounded regex patterns because synchronous
JavaScript regex execution has no deadline and complex patterns can block the
process. Getters and overridden RegExp methods are ignored.

Diagnostics retain the existing traversal budgets of five levels, 32 errors,
50 issues, ten aggregate children and 16,000 text characters, with at most 4,000
characters per message. Input strings over 64,000 characters are omitted before
truncation. Excessive redaction configuration or invalid regex entries omit error
text instead of returning unsanitized text. Configuration limits are 256 explicit
secrets, 2,048 environment keys, 32 regex rules, 4,096 characters per regex and
64,000 combined secret characters before encoding expansion.

`formatIconctlError()` renders the sanitized messages, codes, HTTP statuses,
issues, causes and aggregate children as at most 8,000 characters of plain text.
HTTP response mapping, localized messages and access policy remain host decisions.
Supply all application-known credentials, including custom provider tokens. These
helpers cannot discover every application secret or recognize every local path.
Expose only the fields your API permits and render messages as text.

A timeout or rate limit can be retried under a bounded host policy; invalid credentials and missing file access need a configuration change. Preserve the diagnostic and job ID so an operator can identify the failed stage and source.

## Figma deadlines and cancellation

| Option | Default | Scope |
| --- | --- | --- |
| `requestTimeoutMs` | `30_000` ms | Each Figma API or SVG download request, including headers and the complete body |
| `oauthTimeoutMs` | `15_000` ms | Each Figma OAuth token or refresh request, including headers and the complete body |
| `signal` | Unset | Caller cancellation of the sync or inspection |

Timeout values must be finite positive integers. They are request deadlines, not a deadline for the entire job. When OAuth refresh is shared, `oauthTimeoutMs` bounds each token waiter's wait independently. The shared transport follows the latest deadline of its joined waiters; a later waiter with a longer deadline can extend it. A short waiter's timeout or cancellation does not truncate another waiter's refresh. The identity session retains rotated credentials across different timeout policies. These options are SDK options; they do not imply corresponding CLI flags. Remote Iconify sources retain their own documented transport limits.

Cancellation before output commit preserves previous outputs; once commit begins, the operation completes that commit. Processing observes cancellation between synchronous icon operations. Cancelling a waiter does not cancel an OAuth refresh shared with other jobs: that refresh may finish and save renewed local credentials after the cancelled waiter rejects. PATs never refresh automatically. See [Figma authorization](/figma#oauth-login-and-automatic-renewal) for credential priority and authorization setup.

## Inspect Figma credentials

`inspectFigmaAuth()` reports all credential sources without exposing tokens or credential file paths. The default performs local reads only: **no network requests, no refreshes and no writes**. It does not load your project config; pass a source's configured PAT as `token` when that source has one.

```ts
import { inspectFigmaAuth } from '@iconctl/core'

const offlineReport = await inspectFigmaAuth({ env: process.env })

// An explicit network check of the selected source's access to this file.
const verifiedReport = await inspectFigmaAuth({
  env: process.env,
  verify: true,
  file: 'https://www.figma.com/design/AbCdEf123456/Icons',
  requestTimeoutMs: 30_000,
  oauthTimeoutMs: 15_000,
})
```

The result is `{ source, sources }`. Each source reports `configured`, `selected`, `validity`, `expiresAt` and an optional sanitized `error`. Selection follows this order:

1. `config-token`: the explicit `token` option.
2. `environment-token`: `FIGMA_TOKEN`.
3. `environment-oauth`: `FIGMA_CLIENT_ID`, `FIGMA_CLIENT_SECRET` and `FIGMA_REFRESH_TOKEN` together.
4. `local-oauth`: saved credentials.

`source` is `none` when no credentials are configured. Partial environment OAuth remains an invalid selected source when no PAT takes precedence, matching normal authentication's error instead of silently falling back. Malformed local files are reported even when another source is selected.

| Validity | Interpretation |
| --- | --- |
| `unknown` | Not checked, or the check could not establish credential validity; inspect `error` for file access, scope, rate limit or network failures |
| `valid` | The selected source passed the requested network check |
| `invalid` | Incomplete/malformed configuration or an explicit credential rejection |
| `expired` | A saved local access token has expired |

Only `verify: true` performs network checks, and only for the selected source. Without `file`, it requests `/v1/me`; with `file`, it makes a minimal file request with `depth=1`. HTTP 401 marks credentials invalid. An ordinary file HTTP 403 or 429 reports `unknown` with the HTTP diagnostic; it does not prove that the token is invalid. Nonselected sources are not verified, while locally known configuration errors and expiry remain visible.

Verification never refreshes local OAuth, including expired credentials, and does not write credentials or response caches. Environment OAuth verification uses the same identity's in-memory session as normal sync and refreshes it when needed, retaining rotated credentials for subsequent syncs. Its `expiresAt` remains `null` because that session does not expose expiry metadata. A refresh rejection with HTTP 400, 401 or 403 is invalid. A network refresh can affect the provider's active token, so coordinate jobs sharing an authorization across processes. Caller abort rejects with `IconctlAbortError`; other check failures appear in the selected source's sanitized `error`. `unknown` should remain distinguishable from invalid credentials in the host UI.

## Durable server OAuth

`createFigmaAuthProvider` opts environment OAuth into persistent rotation. Existing
config-token, environment-token, environment-OAuth and local-login priority is
preserved. The default SDK authentication remains unchanged.

```ts
import { createFigmaAuthProvider, createFileFigmaCredentialStore, sync } from '@iconctl/core'

const provider = createFigmaAuthProvider({
  store: createFileFigmaCredentialStore({ directory: '/private/data/credentials/figma-oauth' }),
  env: process.env,
})
const status = await provider.inspect()
await sync({ config, figmaAuthProvider: provider })
// Explicit administrative refresh, returning secret-free local status.
await provider.refresh({ oauthTimeoutMs: 15_000 })
```

The provider captures an environment copy. Set the complete `FIGMA_CLIENT_ID`,
`FIGMA_CLIENT_SECRET`, `FIGMA_REFRESH_TOKEN` bootstrap triple. Identity is SHA-256
of `JSON.stringify([trimmedClientId, trimmedClientSecret, trimmedRefreshToken])`.
Each identity uses a version-1 `<identity>.json` file, compatible with existing
Giga server storage when pointed at its `credentials/figma-oauth` directory.
Keep the original bootstrap triple after rotation. Changing it selects a new
identity. Store files contain secrets and require private storage and backups.

`inspect()` reads local state only. Unverified tokens have `unknown` validity.
It never creates directories, refreshes or verifies with Figma. Normal use
refreshes five minutes before expiry and retries a rejected access token.
`refresh()` forces the selected OAuth source to refresh, and leaves PATs unchanged.

File storage reuses cross-process locks, atomic replacement and mode `0600`.
`FigmaCredentialStore` supports custom database/secret-store adapters through
`read(identity)` and `update(identity, action)`. The adapter must hold an
identity-scoped cross-process lock for the entire read/action/write transaction,
atomically persist the callback result before resolving, and retain the previous
record when the callback fails. Core deduplicates refreshes within each adapter
instance. Database encryption, lock renewal and backup policy belong to the host.

Pass per-call cancellation/deadlines with `provider(source, sourceIndex, options)`
or configure them on the provider. The callable can be supplied directly to both
`sync` and `preflightFigmaNaming`. Their own request signals do not automatically
change a custom provider's policy. Cancellation stops that caller's wait. Shared
refresh work continues under its own deadline and persists a successfully rotated
refresh token even after all waiters cancel. A timeout is not proof that rotation
was rolled back. Retry through the same store. Persistence failures require
operator attention because a provider may already have consumed the old token.

## Multi-collection snapshots

`createIconBundle(result)` detaches a portable version-1 snapshot from a complete
sync result. It retains merged JSON and regional JSON, `sourceIndex`, `fileKey`,
`regionId` and `prefix`. Empty regions remain present. Runtime paths, counts and
output destinations are omitted. Incomplete results and inconsistent region
counts are rejected. Persist the returned bundle using your host's transaction.

```ts
import { createIconBundle, validateIconBundle, compareIconBundles, hashIconBundle } from '@iconctl/core'

const bundle = createIconBundle(result)
validateIconBundle(savedBundle)
const comparison = compareIconBundles(savedBundle, bundle)
const hash = hashIconBundle(bundle)
```

General mode is the default. Region identity is the pair `sourceIndex` and
`regionId`. Different collections may share a prefix and contain independently
processed icons that a later source shadows in the merged output. `fileKey`
remains metadata and a changed file is reported by `fileKeyChanged`.

Pass `{ mode: 'strict' }` to any helper for Giga-compatible partition validation.
The merged collection must be non-empty, regional prefixes must be unique, and
every merged icon or alias must belong to exactly one region with equal effective
rendering. Empty regions are allowed. Merged-only historical snapshots are also
valid. Strict comparison identifies regional collections by prefix, so source
reordering does not produce moves. General comparison uses the source/region pair.

Comparison reuses Core's alias, dimension, transform and hidden-state resolution.
It reports merged changes, per-collection changes, collection addition/removal
including empty collections, and `moves` with removed/added membership keys.
Metadata-only edits can change a hash without changing effective rendering.

Hashes use canonical SHA-256 and ignore top-level `lastModified` in each collection.
General hashes retain region identities and file keys. Strict hashes omit them,
using the historical Giga `{ json, regions }` prefix-map content, or merged JSON
alone when there are no regions. Object keys use `localeCompare` ordering and
arrays retain their order. Hashes preserve stored JSON representation, so explicit
defaults and aliases can hash differently while comparing as the same rendering.
Only finite JSON data with at most 128 nested levels is accepted. Host-specific
versioning, release notes, storage and publishing policies remain outside Core.
