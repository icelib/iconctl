import type { IconifyJSON } from '@iconify/types'
import type { ResolvedIconctlConfig } from './config'
import type { FigmaNameEntry } from './figma-naming'
import type { ResolvedFigmaSourceConfig } from './sources/types'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'pathe'
import { lock } from 'proper-lockfile'
import { IconctlError } from './errors'
import { parseFigmaFileKey } from './file-key'
import { canonicalTarget } from './output-transaction'

export interface FigmaNamingMapping {
  nodeId: string
  originalName: string
  baseName: string
  parentPath: string[]
  regionId?: string
  figmaUrl: string
  name?: string
  previousName?: string
}

export interface FigmaNamingPlan {
  sourceIndex: number
  fileKey: string
  namespace: string
  fileVersion: string
  lastModified: string
  policy: 'error' | 'suffix-node-id'
  preserveNames?: boolean
  mappings: FigmaNamingMapping[]
  changes: {
    added: string[]
    removed: string[]
    renamed: { nodeId: string, from: string, to: string }[]
    disambiguated: { nodeId: string, from: string, to: string }[]
  }
}

export interface FigmaNamingManifestSource {
  fileKey: string
  namespace: string
  entries: Record<string, FigmaNameEntry>
  activeNodeIds: string[]
}

export interface FigmaNamingManifest {
  version: 1
  sources: Record<string, FigmaNamingManifestSource>
}

export function preservesFigmaNames(source: ResolvedFigmaSourceConfig): boolean {
  return source.naming?.preserveNames ?? source.naming?.duplicates === 'suffix-node-id'
}

export type FigmaNamingPolicy = 'source' | 'preserve' | 'mixed'

/** Resolves explicit overrides and the duplicate policy default for Figma sources only. */
export function resolveFigmaNamingPolicy(config: ResolvedIconctlConfig): FigmaNamingPolicy | undefined {
  let policy: FigmaNamingPolicy | undefined
  for (const source of config.sources) {
    if (source.type === 'figma') {
      const current = preservesFigmaNames(source) ? 'preserve' : 'source'
      if (policy && policy !== current) {
        return 'mixed'
      }
      policy = current
    }
  }
  return policy
}

export function usesFigmaNamingManifest(config: ResolvedIconctlConfig): boolean {
  const policy = resolveFigmaNamingPolicy(config)
  return !!policy && (policy !== 'source' || config.pruneNamingManifest === true)
}

export function figmaNamingSourceKey(fileKey: string, namespace = ''): string {
  return JSON.stringify([fileKey, namespace])
}

export function namingManifestPath(config: ResolvedIconctlConfig, cwd: string): string {
  return resolve(cwd, config.namingManifest ?? '.iconctl-names.json')
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function invalidManifest(cause: unknown) {
  return new IconctlError('Invalid Figma naming manifest. Restore a valid version-1 manifest or explicitly review and repair its name assignments; it will not be reset automatically.', { code: 'FIGMA_NAMING_MANIFEST_INVALID', cause })
}

export function validateFigmaNamingManifest(value: unknown): asserts value is FigmaNamingManifest {
  try {
    if (!record(value) || value['version'] !== 1 || !record(value['sources'])) {
      throw new Error('Expected version 1 and a sources object')
    }
    for (const [key, source] of Object.entries(value['sources'])) {
      if (!record(source) || typeof source['fileKey'] !== 'string' || !source['fileKey']
        || typeof source['namespace'] !== 'string' || key !== figmaNamingSourceKey(source['fileKey'], source['namespace'])
        || !record(source['entries']) || !Array.isArray(source['activeNodeIds'])) {
        throw new Error('Invalid source identity or entries')
      }
      const names = new Set<string>()
      for (const [id, entry] of Object.entries(source['entries'])) {
        if (!id || !record(entry) || typeof entry['name'] !== 'string' || !entry['name'].trim()
          || typeof entry['baseName'] !== 'string' || !entry['baseName'].trim() || names.has(entry['name'])) {
          throw new Error('Empty or duplicate public name')
        }
        names.add(entry['name'])
      }
      const ids = source['activeNodeIds']
      if (ids.some(id => typeof id !== 'string' || !Object.hasOwn(source['entries'] as object, id)) || new Set(ids).size !== ids.length) {
        throw new Error('Invalid active node IDs')
      }
    }
  }
  catch (error) {
    throw invalidManifest(error)
  }
}

export async function readFigmaNamingManifest(file: string): Promise<FigmaNamingManifest> {
  let text: string
  try {
    text = await readFile(file, 'utf8')
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { version: 1, sources: {} }
    }
    throw new IconctlError('Could not read Figma naming manifest.', { code: 'FIGMA_NAMING_MANIFEST_INVALID', cause: error })
  }
  let value: unknown
  try {
    value = JSON.parse(text)
  }
  catch (error) {
    throw invalidManifest(error)
  }
  validateFigmaNamingManifest(value)
  return value
}

export type FigmaNamingReconciliation
  = | { complete: true, manifest: FigmaNamingManifest }
    | { complete: false, missing: string[], ambiguous: string[] }

/** Match a historical snapshot only to unique, known owners, retaining inactive assignments. */
export function reconcileFigmaNamingManifest(seed: FigmaNamingManifest, json: IconifyJSON): FigmaNamingReconciliation {
  validateFigmaNamingManifest(seed)
  const names = new Set([...Object.keys(json.icons), ...Object.keys(json.aliases ?? {})])
  const owners = new Map<string, number>()
  for (const source of Object.values(seed.sources)) {
    for (const { name } of Object.values(source.entries)) {
      owners.set(name, (owners.get(name) ?? 0) + 1)
    }
  }
  const missing = [...names].filter(name => !owners.has(name)).sort()
  const ambiguous = [...names].filter(name => (owners.get(name) ?? 0) > 1).sort()
  if (missing.length || ambiguous.length) {
    return { complete: false, missing, ambiguous }
  }
  const manifest = structuredClone(seed)
  for (const source of Object.values(manifest.sources)) {
    source.activeNodeIds = Object.keys(source.entries).filter(id => names.has(source.entries[id]!.name)).sort()
  }
  return { complete: true, manifest }
}

// Determine ownership from configuration, independent of cache metadata and output paths.
function namingKeys(config: ResolvedIconctlConfig, preserve: boolean) {
  return new Set(config.sources.flatMap(source => source.type === 'figma' && preservesFigmaNames(source) === preserve
    ? [figmaNamingSourceKey(parseFigmaFileKey(source.file), source.naming?.namespace)]
    : []))
}

/** A shared file can hold unrelated sources. Expose only ownership used by this run. */
export function currentNamingManifest(manifest: FigmaNamingManifest | undefined, config: ResolvedIconctlConfig): FigmaNamingManifest | undefined {
  if (!manifest) {
    return undefined
  }
  const sources: FigmaNamingManifest['sources'] = {}
  for (const key of namingKeys(config, true)) {
    const source = manifest.sources[key]
    if (source) {
      sources[key] = source
    }
  }
  return Object.keys(sources).length ? { version: 1, sources } : undefined
}

/** Protect preserved identities even when another source selects the same file and namespace. */
export function pruneSourceNames(manifest: FigmaNamingManifest, config: ResolvedIconctlConfig): boolean {
  const preserved = namingKeys(config, true)
  let changed = false
  for (const key of namingKeys(config, false)) {
    if (!preserved.has(key) && Object.hasOwn(manifest.sources, key)) {
      delete manifest.sources[key]
      changed = true
    }
  }
  return changed
}

/** Stable ordering makes this file suitable for code review and source control. */
export function serializeFigmaNamingManifest(manifest: FigmaNamingManifest): string {
  return `${JSON.stringify({
    version: 1,
    sources: Object.fromEntries(Object.entries(manifest.sources).sort(([a], [b]) => a.localeCompare(b)).map(([key, source]) => [key, {
      ...source,
      activeNodeIds: [...source['activeNodeIds']].sort(),
      entries: Object.fromEntries(Object.entries(source['entries']).sort(([a], [b]) => a.localeCompare(b))),
    }])),
  }, null, 2)}\n`
}

export async function writeFigmaNamingManifest(file: string, manifest: FigmaNamingManifest): Promise<void> {
  await writeFile(file, serializeFigmaNamingManifest(manifest), 'utf8')
}

/** Keep the lock outside output directories, which may be atomically replaced. */
export async function withFigmaNamingLock<T>(file: string, action: (assertOwned: () => void) => Promise<T>): Promise<T> {
  const canonical = await canonicalTarget(file)
  const lockfilePath = join(tmpdir(), `iconctl-names-${createHash('sha256').update(canonical.path).digest('hex')}.lock`)
  let compromised = false
  const assertOwned = () => {
    if (compromised) {
      throw new IconctlError('Figma naming lock was lost; retry the sync.', { code: 'FIGMA_NAMING_LOCK_LOST', retryable: true })
    }
  }
  let release: () => Promise<void>
  try {
    release = await lock(canonical.path, {
      realpath: false,
      lockfilePath,
      stale: 30_000,
      update: 10_000,
      retries: 0,
      onCompromised: () => { compromised = true },
    })
  }
  catch (error) {
    throw new IconctlError('Cannot lock the Figma naming manifest. Another sync may be running; retry after it completes.', { code: 'FIGMA_NAMING_LOCKED', retryable: true, cause: error })
  }
  try {
    assertOwned()
    const result = await action(assertOwned)
    assertOwned()
    return result
  }
  finally {
    if (!compromised) {
      await release()
    }
  }
}
