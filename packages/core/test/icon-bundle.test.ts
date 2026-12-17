import type { IconifyJSON } from '@iconify/types'
import type { IconBundle, IconBundleRegion } from '../src'
import { compareIconBundles, createIconBundle, hashIconBundle, validateIconBundle } from '../src'

const home = { body: '<path/>' }
const logo = { body: '<circle/>' }
const json: IconifyJSON = { prefix: 'giga', icons: { home, logo }, width: 24, height: 24, lastModified: 1 }
function region(prefix: string, icons: IconifyJSON['icons'], sourceIndex = 0, regionId = prefix): IconBundleRegion {
  return { sourceIndex, regionId, fileKey: 'file', prefix, json: { prefix, width: 24, height: 24, icons } }
}
function bundle(regions = [region('giga-mono', { home }), region('giga-brand', { logo })]): IconBundle {
  return { version: 1, json: structuredClone(json), regions }
}
const strict = { mode: 'strict' } as const

it('creates detached portable content from complete sync results and preserves empty collections', () => {
  const input = bundle([region('mono', { home, logo }), region('empty', {})])
  const regionSnapshots = input.regions.map(item => ({ ...item, count: Object.keys(item.json.icons).length, outputFile: '/runtime/output.json' }))
  const output = createIconBundle({ complete: true, json: input.json, regionSnapshots }, strict)
  expect(output).toEqual(input)
  output.json.icons['home']!.body = 'changed'
  expect(input.json.icons['home']).toEqual(home)
  expect(JSON.stringify(output)).not.toContain('/runtime')
  expect(() => createIconBundle({ complete: false, json })).toThrow('incomplete')
  expect(() => createIconBundle({ complete: true, json, regionSnapshots: [{ ...regionSnapshots[0]!, count: 100 }] })).toThrow('count')
})

it('allows shared prefixes and independently processed shadowed icons in general mode', () => {
  const input = bundle([region('same', { home }), region('same', { home: { body: 'shadowed' } }, 1)])
  expect(() => validateIconBundle(input)).not.toThrow()
  expect(() => validateIconBundle(input, strict)).toThrow('unique region prefixes')
  expect(compareIconBundles(undefined, input).regions).toHaveLength(2)
})

it('requires unique source/region identities and matching prefix metadata in every mode', () => {
  expect(() => validateIconBundle(bundle([region('same', {}), region('same', {})]))).toThrow('Duplicate')
  const input = bundle()
  input.regions[0]!.prefix = 'other'
  expect(() => validateIconBundle(input)).toThrow('prefix')
  expect(() => validateIconBundle({ ...bundle(), version: 2 })).toThrow('version')
  expect(() => validateIconBundle({ ...bundle(), regions: {} })).toThrow('structure')
  expect(() => validateIconBundle(bundle([region('mono', {}, -1)]))).toThrow('identity')
  expect(() => validateIconBundle(bundle(), { mode: 'other' } as never)).toThrow('mode')
})

it('strictly validates missing, duplicate, foreign and changed owners', () => {
  expect(() => validateIconBundle(bundle([region('mono', { home })]), strict)).toThrow('missing a region')
  expect(() => validateIconBundle(bundle([region('mono', { home, logo }), region('other', { home })]), strict)).toThrow('duplicated')
  expect(() => validateIconBundle(bundle([region('mono', { home, logo, foreign: home })]), strict)).toThrow('missing from')
  expect(() => validateIconBundle(bundle([region('mono', { home: { ...home, width: 16 }, logo })]), strict)).toThrow('renders differently')
  expect(() => validateIconBundle({ version: 1, json: { prefix: 'giga', icons: {} }, regions: [] }, strict)).toThrow('non-empty')
  expect(() => validateIconBundle(bundle([region('empty', {}), ...bundle().regions]), strict)).not.toThrow()
})

it('compares resolved aliases, defaults, transforms and hidden state', () => {
  const aliased: IconifyJSON = { prefix: 'giga', width: 24, height: 24, icons: { home }, aliases: { logo: { parent: 'home', hFlip: true } } }
  const resolved: IconifyJSON = { prefix: 'mono', icons: { home: { ...home, width: 24, height: 24 }, logo: { ...home, width: 24, height: 24, hFlip: true } } }
  const before: IconBundle = { version: 1, json: aliased, regions: [{ ...region('mono', {}), json: resolved }] }
  expect(() => validateIconBundle(before, strict)).not.toThrow()
  const after = structuredClone(before)
  after.json = { ...structuredClone(resolved), prefix: 'giga' }
  expect(compareIconBundles(before, after, strict).hasChanges).toBe(false)
  after.json.icons['home']!.hidden = true
  after.regions[0]!.json.icons['home']!.hidden = true
  expect(compareIconBundles(before, after, strict).merged.diff.changed).toEqual(['home'])
  const invalid = structuredClone(before)
  invalid.json.aliases!['logo']!.parent = 'missing'
  expect(() => validateIconBundle(invalid)).toThrow('alias')
})

it('reports empty collection changes and moves without changing merged content', () => {
  const before = bundle([region('mono', { home }), region('brand', { logo }), region('old-empty', {})])
  const after = bundle([region('mono', {}), region('brand', { home, logo }), region('new-empty', {})])
  const result = compareIconBundles(before, after, strict)
  expect(result.hasChanges).toBe(true)
  expect(result.merged.hasChanges).toBe(false)
  expect(result.moves).toEqual([{ name: 'home', from: ['mono'], to: ['brand'] }])
  expect(result.regions.find(item => item.key === 'old-empty')?.collectionRemoved).toBe(true)
  expect(result.regions.find(item => item.key === 'new-empty')?.collectionAdded).toBe(true)
  expect(result.regions.find(item => item.key === 'brand')?.comparison.diff.added).toEqual(['home'])
})

it('uses source plus region identity generally and prefix identity in strict mode', () => {
  const before = bundle()
  const after = structuredClone(before)
  after.regions.forEach((item) => {
    item.sourceIndex = 9
  })
  expect(compareIconBundles(before, after).hasChanges).toBe(true)
  expect(compareIconBundles(before, after, strict).hasChanges).toBe(false)
  after.regions = structuredClone(before.regions)
  after.regions[0]!.fileKey = 'new-file'
  expect(compareIconBundles(before, after).regions.some(item => item.fileKeyChanged)).toBe(true)
})

it('hashes content deterministically while ignoring timestamps and region order', () => {
  const before = bundle()
  const after = structuredClone(before)
  after.json.lastModified = 200
  after.regions.reverse()
  after.regions[0]!.json.lastModified = 400
  expect(hashIconBundle(before)).toBe(hashIconBundle(after))
  expect(hashIconBundle(before, strict)).toBe(hashIconBundle(after, strict))
  after.regions[0]!.fileKey = 'another'
  after.regions[0]!.sourceIndex = 12
  expect(hashIconBundle(before)).not.toBe(hashIconBundle(after))
  expect(hashIconBundle(before, strict)).toBe(hashIconBundle(after, strict))
  after.json.info = { name: 'Changed metadata', total: 2, author: { name: 'Designer' }, license: { title: 'MIT' } }
  expect(hashIconBundle(before, strict)).not.toBe(hashIconBundle(after, strict))
})

it('keeps frozen legacy merged-only and regional Giga hashes', () => {
  expect(hashIconBundle(bundle([]), strict)).toBe('4920762afdf986273b8086756fce8ae015a7678b1aeae2fbafbbaaf03df975c4')
  expect(hashIconBundle(bundle(), strict)).toBe('3eafb35b7d179b76206e8d946222d90f54d7e3c63bca3ec9afcb73ec7959398d')
})

it('supports historical merged-only snapshots and detects their transition to regions', () => {
  expect(() => validateIconBundle(bundle([]), strict)).not.toThrow()
  expect(compareIconBundles(bundle([]), bundle(), strict).hasChanges).toBe(true)
  expect(hashIconBundle(bundle([]), strict)).not.toBe(hashIconBundle(bundle(), strict))
})

it('rejects cyclic and non-JSON metadata with bounded nesting', () => {
  const input = bundle()
  Object.assign(input.json, { cycle: input.json })
  expect(() => hashIconBundle(input)).toThrow('cyclic')
  expect(() => hashIconBundle({ ...bundle(), json: { ...json, width: Number.NaN } })).toThrow('finite')
  const deep = bundle()
  let cursor: Record<string, unknown> = deep as unknown as Record<string, unknown>
  for (let i = 0; i < 130; i++) {
    const next = {}
    cursor['next'] = next
    cursor = next
  }
  expect(() => validateIconBundle(deep)).toThrow('depth')
})
