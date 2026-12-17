import type { IconifyJSON } from '@iconify/types'
import type { IconSetComparison } from './diff'
import type { FigmaRegionSnapshot } from './region-outputs'
import type { SyncResult } from './sync'
import { createHash } from 'node:crypto'
import { compareIconSets } from './diff'
import { IconctlError } from './errors'
import { normalizeIconifyJson } from './iconify-json'

export interface IconBundleRegion {
  sourceIndex: number
  fileKey: string
  regionId: string
  prefix: string
  json: IconifyJSON
}

/** Portable content only. Output paths and per-run state are deliberately excluded. */
export interface IconBundle {
  version: 1
  json: IconifyJSON
  regions: IconBundleRegion[]
}

export interface IconBundleOptions {
  /** General permits independent/shadowed collections. Strict requires a partition. */
  mode?: 'general' | 'strict'
}

export interface IconBundleRegionComparison {
  /** General uses JSON.stringify([sourceIndex, regionId]). Strict uses prefix. */
  key: string
  before?: IconBundleRegion
  after?: IconBundleRegion
  collectionAdded: boolean
  collectionRemoved: boolean
  fileKeyChanged: boolean
  comparison: IconSetComparison
}

export interface IconBundleComparison {
  merged: IconSetComparison
  regions: IconBundleRegionComparison[]
  /** Membership removed from one collection and added to another for the same name. */
  moves: { name: string, from: string[], to: string[] }[]
  hasChanges: boolean
}

function invalid(message: string): never {
  throw new IconctlError(message, { code: 'INVALID_ICON_BUNDLE', operation: 'icon-bundle' })
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function strictMode(options: IconBundleOptions) {
  if (options.mode !== undefined && options.mode !== 'general' && options.mode !== 'strict') {
    invalid('Unknown icon bundle validation mode.')
  }
  return options.mode === 'strict'
}

function normalized(value: unknown, strict: boolean) {
  const result = normalizeIconifyJson(value)
  if (result.issues.length) {
    invalid('Invalid icon bundle collection or alias reference.')
  }
  if (strict && (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(result.json.prefix)
    || Object.entries(result.json.icons).some(([name, icon]) => !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) || !icon.body.trim()))) {
    invalid('Strict icon bundles require valid prefixes, icon names and non-empty bodies.')
  }
  return result.json
}

// Retains the historical Giga object ordering and undefined-key behavior.
function canonical(value: unknown, ancestors = new Set<object>(), depth = 0): string {
  if (depth > 128) {
    invalid('Icon bundle metadata exceeds the supported depth.')
  }
  if (value && typeof value === 'object') {
    if (ancestors.has(value)) {
      invalid('Icon bundles cannot contain cyclic metadata.')
    }
    if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
      invalid('Icon bundles require plain JSON objects.')
    }
    ancestors.add(value)
    try {
      if (Array.isArray(value)) {
        return `[${Array.from(value, item => canonical(item, ancestors, depth + 1)).join(',')}]`
      }
      return `{${Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${canonical(item, ancestors, depth + 1)}`).join(',')}}`
    }
    finally {
      ancestors.delete(value)
    }
  }
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) {
    return JSON.stringify(value)
  }
  invalid('Icon bundles require finite JSON data.')
}

/** Assert portable structure. Strict mode additionally checks effective rendering ownership. */
export function validateIconBundle(value: unknown, options: IconBundleOptions = {}): asserts value is IconBundle {
  const strict = strictMode(options)
  if (!record(value) || value['version'] !== 1 || !Array.isArray(value['regions'])) {
    invalid('Invalid icon bundle structure or version.')
  }
  const merged = normalized(value['json'], strict)
  if (strict && !Object.keys(merged.icons).length) {
    invalid('Strict icon bundles require a non-empty merged collection.')
  }
  const identities = new Set<string>()
  const prefixes = new Set<string>()
  const remaining = new Set(Object.keys(merged.icons))
  for (const region of value['regions']) {
    if (!record(region) || !Number.isSafeInteger(region['sourceIndex']) || (region['sourceIndex'] as number) < 0
      || typeof region['regionId'] !== 'string' || !region['regionId'].trim()
      || typeof region['fileKey'] !== 'string' || !region['fileKey'].trim()
      || typeof region['prefix'] !== 'string') {
      invalid('Invalid icon bundle region identity.')
    }
    const key = JSON.stringify([region['sourceIndex'], region['regionId']])
    if (identities.has(key)) {
      invalid('Duplicate icon bundle region identity.')
    }
    identities.add(key)
    const json = normalized(region['json'], strict)
    if (json.prefix !== region['prefix']) {
      invalid('Icon bundle region prefix does not match its collection.')
    }
    if (strict) {
      if (prefixes.has(json.prefix)) {
        invalid('Strict icon bundles require unique region prefixes.')
      }
      prefixes.add(json.prefix)
      for (const [name, icon] of Object.entries(json.icons)) {
        if (!remaining.delete(name) || JSON.stringify(icon) !== JSON.stringify(merged.icons[name])) {
          invalid('Region icon is duplicated, missing from the merge or renders differently.')
        }
      }
    }
  }
  // Historical snapshots containing only the merged collection remain valid.
  if (strict && value['regions'].length && remaining.size) {
    invalid('Merged icons are missing a region owner.')
  }
  // Bound recursive metadata and reject cycles/non-JSON values before persistence/hash.
  canonical(value)
}

/** Build an independent snapshot from a complete sync result, including empty regions. */
export function createIconBundle(result: Pick<SyncResult, 'complete' | 'json' | 'regionSnapshots'>, options: IconBundleOptions = {}): IconBundle {
  if (result.complete !== true) {
    invalid('Cannot create an icon bundle from an incomplete sync.')
  }
  const regions = result.regionSnapshots ?? []
  if (!Array.isArray(regions)) {
    invalid('Invalid sync region snapshots.')
  }
  const bundle: IconBundle = {
    version: 1,
    json: result.json,
    regions: regions.map((region: FigmaRegionSnapshot) => {
      if (!region || !Number.isSafeInteger(region.count) || region.count < 0 || !region.json
        || region.count !== Object.keys(region.json.icons ?? {}).length + Object.keys(region.json.aliases ?? {}).length) {
        invalid('Region snapshot count does not match its collection.')
      }
      const { sourceIndex, fileKey, regionId, prefix, json } = region
      return { sourceIndex, fileKey, regionId, prefix, json }
    }),
  }
  validateIconBundle(bundle, options)
  return JSON.parse(JSON.stringify(bundle)) as IconBundle
}

function regionKey(region: IconBundleRegion, strict: boolean): string {
  return strict ? region.prefix : JSON.stringify([region.sourceIndex, region.regionId])
}

export function compareIconBundles(previous: IconBundle | undefined, next: IconBundle, options: IconBundleOptions = {}): IconBundleComparison {
  if (previous !== undefined) {
    validateIconBundle(previous, options)
  }
  validateIconBundle(next, options)
  const strict = strictMode(options)
  const before = new Map(previous?.regions.map(region => [regionKey(region, strict), region]))
  const after = new Map(next.regions.map(region => [regionKey(region, strict), region]))
  const keys = [...new Set([...before.keys(), ...after.keys()])].sort()
  const regions = keys.map((key): IconBundleRegionComparison => {
    const left = before.get(key)
    const right = after.get(key)
    return {
      key,
      ...(left ? { before: left } : {}),
      ...(right ? { after: right } : {}),
      collectionAdded: !left,
      collectionRemoved: !right,
      fileKeyChanged: !strict && Boolean(left && right && left.fileKey !== right.fileKey),
      comparison: compareIconSets(left?.json, right?.json ?? { prefix: left!.prefix, icons: {} }),
    }
  })
  const membership = (collections: Map<string, IconBundleRegion>) => {
    const members = new Map<string, Set<string>>()
    for (const [key, region] of collections) {
      for (const name of Object.keys(normalized(region.json, false).icons)) {
        const keys = members.get(name) ?? new Set<string>()
        keys.add(key)
        members.set(name, keys)
      }
    }
    return members
  }
  const leftMembers = membership(before)
  const rightMembers = membership(after)
  const moves: IconBundleComparison['moves'] = []
  for (const name of [...leftMembers.keys()].sort()) {
    const left = leftMembers.get(name)!
    const right = rightMembers.get(name) ?? new Set<string>()
    const from = [...left].filter(key => !right.has(key)).sort()
    const to = [...right].filter(key => !left.has(key)).sort()
    if (from.length && to.length) {
      moves.push({ name, from, to })
    }
  }
  const merged = compareIconSets(previous?.json, next.json)
  return { merged, regions, moves, hasChanges: merged.hasChanges || regions.some(region => region.collectionAdded || region.collectionRemoved || region.fileKeyChanged || region.comparison.hasChanges) }
}

function content(json: IconifyJSON) {
  const { lastModified: _lastModified, ...rest } = json
  return rest
}

/** Strict hashes are compatible with historical Giga merged/region snapshot hashes. */
export function hashIconBundle(bundle: IconBundle, options: IconBundleOptions = {}): string {
  validateIconBundle(bundle, options)
  const strict = strictMode(options)
  const regions = strict
    ? Object.fromEntries(bundle.regions.map(region => [region.prefix, content(region.json)]))
    : [...bundle.regions].sort((a, b) => regionKey(a, false).localeCompare(regionKey(b, false))).map(region => ({ sourceIndex: region.sourceIndex, fileKey: region.fileKey, regionId: region.regionId, prefix: region.prefix, json: content(region.json) }))
  const payload = strict && !bundle.regions.length ? content(bundle.json) : { json: content(bundle.json), regions }
  return createHash('sha256').update(canonical(payload)).digest('hex')
}
