import type { FigmaSourceConfig, IconctlConfig } from '../src'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { IconSet } from '@iconify/tools'
import { emptyIconSet, exportOutputs, preflightFigmaNaming, resolveConfig, sync } from '../src'
import * as changelog from '../src/changelog'

const regions = {
  '1:1': { output: { dir: 'ui', prefix: 'mono' } },
  '1:2': { color: false, output: { dir: 'brand', prefix: 'original' } },
} as const
const source: FigmaSourceConfig = { type: 'figma', file: 'AbCdEfGhIjKlMnOpQrStUv', token: 'fixture', regions, naming: { duplicates: 'suffix-node-id' } }
const absoluteBoundingBox = { x: 0, y: 0, width: 24, height: 24 }
const solid = '<path fill="#123456" stroke="#654321" d="M1 1h20v20H1z"/>'
const gradient = '<defs><linearGradient id="paint"><stop stop-color="#ffbc40"/><stop offset="1" stop-color="#ff6606"/></linearGradient></defs><path fill="url(#paint)" d="M0 0h24v24H0z"/><path fill="white" opacity=".4" d="M1 1h4v4z"/>'

function icon(id: string, name: string) {
  return { id, name, type: 'COMPONENT', absoluteBoundingBox, children: [] }
}

function region(id: string, children: unknown[], type = 'SECTION') {
  return { id, name: 'Icons', type, absoluteBoundingBox, children }
}

function config(options: Partial<IconctlConfig> = {}) {
  return resolveConfig({ prefix: 'brand', sources: [source], output: { json: 'icons.json' }, ...options })
}

let cwd: string
let children: unknown[]
let revision: number
let requests: URL[]
async function readJson(file: string) {
  return JSON.parse(await readFile(join(cwd, file), 'utf8'))
}

beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), 'iconctl-regions-'))
  revision = 1
  requests = []
  children = [region('1:1', [icon('2:1', 'Bell')], 'FRAME'), region('1:2', [icon('2:2', 'Bell')], 'FRAME')]
  vi.stubGlobal('fetch', async (input: string | URL) => {
    const url = new URL(input)
    requests.push(url)
    if (url.pathname.startsWith('/v1/files/')) {
      return Response.json({
        editorType: 'figma',
        version: String(revision),
        lastModified: `2026-01-0${revision}T00:00:00Z`,
        document: { id: '0:0', type: 'DOCUMENT', children: [region('0:1', [region('0:2', children)], 'CANVAS')] },
      })
    }
    if (url.pathname.startsWith('/v1/images/')) {
      const ids = url.searchParams.get('ids')!.split(',')
      return Response.json({ images: Object.fromEntries(ids.map(id => [id, `https://cdn.example.com/${id}`])) })
    }
    if (url.hostname === 'cdn.example.com') {
      return new Response(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">${url.pathname === '/2:3' ? gradient : solid}</svg>`)
    }
    throw new Error('Unexpected request')
  })
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  await rm(cwd, { recursive: true, force: true })
})

it('descends into region frames and applies different policies to identical paints after disambiguation', async () => {
  const options = { cwd, config: config() }
  const plan = await preflightFigmaNaming(options)
  expect(plan.complete).toBe(true)
  expect(plan.naming[0]!.mappings).toMatchObject([
    { nodeId: '2:1', name: 'bell', regionId: '1:1' },
    { nodeId: '2:2', name: 'bell-2-2', regionId: '1:2' },
  ])
  expect(plan.regions).toMatchObject([
    { sourceIndex: 0, regionId: '1:1', count: 1, prefix: 'mono', outputFile: join(cwd, 'ui/mono.json') },
    { sourceIndex: 0, regionId: '1:2', count: 1, prefix: 'original', outputFile: join(cwd, 'brand/original.json') },
  ])
  expect(requests).toHaveLength(1)
  const result = await sync(options)
  expect(result.naming).toEqual(plan.naming)
  expect(result.processed).toBe(2)
  expect(result.files).toEqual(['icons.json', 'ui/mono.json', 'brand/original.json', '.iconctl-names.json'].map(file => join(cwd, file)))
  const mono = await readJson('ui/mono.json')
  const original = await readJson('brand/original.json')
  expect(result.regionSnapshots).toEqual([{ ...plan.regions[0], json: mono }, { ...plan.regions[1], json: original }])
  expect(result.namingPolicy).toBe('preserve')
  expect(result.namingManifest).toEqual(await readJson('.iconctl-names.json'))
  expect(mono.prefix).toBe('mono')
  const merged = new IconSet(result.json)
  expect(Object.keys(mono.icons)).toEqual(['bell'])
  expect(new IconSet(mono).resolve('bell')).toEqual(merged.resolve('bell'))
  expect(original.prefix).toBe('original')
  expect(Object.keys(original.icons)).toEqual(['bell-2-2'])
  expect(new IconSet(original).resolve('bell-2-2')).toEqual(merged.resolve('bell-2-2'))
  expect(result.json.icons['bell']!.body).toContain('fill="currentColor"')
  expect(result.json.icons['bell']!.body).toContain('stroke="currentColor"')
  expect(result.json.icons['bell-2-2']!.body).toContain('#123456')
  expect(result.json.icons['bell-2-2']!.body).toContain('#654321')
  const cached = await sync(options)
  expect(cached.notModified).toBe(true)
  expect(cached.regionSnapshots).toEqual(result.regionSnapshots)
  expect(cached.namingManifest).toEqual(result.namingManifest)
  expect(cached.namingPolicy).toBe('preserve')
  expect(cached.naming![0]!.mappings.map(item => item.regionId)).toEqual(['1:1', '1:2'])
  const changed = await sync({ cwd, config: config({ sources: [{ ...source, regions: { '1:1': { ...regions['1:1'], color: false }, '1:2': { ...regions['1:2'], color: 'currentColor' } } }] }) })
  expect(changed.notModified).toBe(false)
  expect(changed.json.icons['bell']!.body).toContain('#123456')
  expect(changed.json.icons['bell-2-2']!.body).toContain('currentColor')
})

it('follows the current ancestry through moves, renames and nesting without losing gradients or opacity', async () => {
  const options = { cwd, config: config() }
  const mark = icon('2:1', 'Mark')
  children = [region('1:1', [mark])]
  expect((await sync(options)).json.icons['mark']!.body).toContain('currentColor')
  revision++
  children = [{ ...region('1:2', [region('3:1', [mark, icon('2:3', 'Sun')])]), name: 'Renamed' }]
  const result = await sync(options)
  expect((await readJson('ui/mono.json')).icons).toEqual({})
  expect(Object.keys((await readJson('brand/original.json')).icons).sort()).toEqual(['mark', 'sun'])
  expect(result.json.icons['mark']!.body).toContain('#123456')
  expect(result.json.icons['sun']!.body).toContain('linearGradient')
  expect(result.json.icons['sun']!.body).toContain('#ffbc40')
  expect(result.json.icons['sun']!.body).toContain('#ff6606')
  expect(result.json.icons['sun']!.body).toContain('#fff')
  expect(result.json.icons['sun']!.body).toMatch(/opacity="0?\.4"/)
})

it('rejects missing and overlapping regions before SVG requests and protects previous outputs even with --continue', async () => {
  const options = { cwd, config: config() }
  await sync(options)
  const snapshot = () => Promise.all(['icons.json', 'brand/original.json', 'ui/mono.json', '.iconctl-cache/meta.json', '.iconctl-names.json'].map(file => readFile(join(cwd, file), 'utf8')))
  const before = await snapshot()
  revision++
  requests = []
  children = [
    icon('2:7', 'Loose'),
    icon('2:2', '_draft'),
    { ...icon('2:3', 'Hidden'), visible: false },
    { ...icon('2:4', 'Copy'), type: 'INSTANCE' },
    region('1:1', [icon('2:5', 'Valid'), region('1:2', [icon('2:6', 'Nested')])]),
  ]
  const plan = await preflightFigmaNaming(options)
  expect(plan.complete).toBe(false)
  expect(plan.publicNames).toMatchObject({ deletionsReliable: false, removed: [] })
  expect(plan.issues).toMatchObject([
    { code: 'FIGMA_REGION_MISSING', nodeId: '2:7', name: 'loose', severity: 'error', sourceIndex: 0 },
    { code: 'FIGMA_REGION_CONFLICT', nodeId: '2:6', name: 'nested', severity: 'error', sourceIndex: 0 },
  ])
  await expect(sync({ ...options, continueOnError: true })).rejects.toMatchObject({ issues: plan.issues })
  expect(requests.every(url => url.pathname.startsWith('/v1/files/'))).toBe(true)
  expect(await snapshot()).toEqual(before)
})

it('respects custom color, disabled normalization and later sources that replace a Figma icon', async () => {
  const disabled = await sync({ cwd, config: config({ color: false }), dryRun: true })
  expect(disabled.json.icons['bell']!.body).toContain('#123456')
  const custom = await sync({ cwd, config: config({ color: '#456789' }), dryRun: true })
  expect(custom.json.icons['bell']!.body).toContain('#456789')
  expect(custom.json.icons['bell-2-2']!.body).toContain('#123456')
  await mkdir(join(cwd, 'local'))
  await writeFile(join(cwd, 'local/bell-2-2.svg'), `<svg viewBox="0 0 24 24">${solid}</svg>`)
  const mixed = await sync({ cwd, config: config({ sources: [source, { type: 'directory', dir: 'local' }] }) })
  expect(mixed.json.icons['bell-2-2']!.body).toContain('currentColor')
  expect((await readJson('brand/original.json')).icons['bell-2-2'].body).toContain('#123456')
  const strict: FigmaSourceConfig = {
    ...source,
    regions: { ...regions, '1:2': { ...regions['1:2'], validate: { height: 32 } } },
  }
  await expect(sync({ cwd, config: config({ sources: [strict, { type: 'directory', dir: 'local' }] }) })).rejects.toMatchObject({
    issues: expect.arrayContaining([expect.objectContaining({ stage: 'validation', regionId: '1:2', nodeId: '2:2', message: expect.stringContaining('expected 32') })]),
  })
})

it.each([null, [], {}, { '1:1': 'guess' }, { ' ': 'original' }])('rejects invalid region settings %j', (invalid) => {
  expect(() => config({ sources: [{ ...source, regions: invalid } as unknown as FigmaSourceConfig] })).toThrow(/Figma region/)
})

it('inherits individual fields, overrides filters and transforms, and normalizes before adding prefixes', async () => {
  const instance = (id: string, name: string) => ({ ...icon(id, name), type: 'INSTANCE' })
  children = [
    region('1:1', [icon('2:1', 'Bell'), icon('2:3', 'Draft'), icon('2:4', 'Skip'), instance('2:5', 'Copy')]),
    region('1:2', [instance('2:2', 'Draft'), instance('2:6', 'Skip'), instance('2:7', 'Drop'), icon('2:8', 'Bell'), instance('2:9', 'No')]),
  ]
  const rules: FigmaSourceConfig = {
    ...source,
    naming: { prefix: 'UI', transform: name => `${name} Outline` },
    filter: (_node, name) => name !== 'draft',
    nodeTypes: ['COMPONENT'],
    regions: {
      ...regions,
      '1:2': {
        ...regions['1:2'],
        namePrefix: 'Art-',
        skipPrefix: ['No'],
        nodeTypes: ['INSTANCE'],
        filter: node => node.id !== '2:6',
        transform: (name, node) => node.id === '2:7' ? null : `${name} Logo`,
        validate: { name: '^art-', width: 24 },
      },
    },
  }
  const options = { cwd, config: config({ sources: [rules], validate: { skipPrefix: ['Skip'], name: /^ui-/g, height: 24 } }) }
  const plan = await preflightFigmaNaming(options)
  expect(plan.complete).toBe(true)
  expect(plan.naming[0]!.mappings.map(item => item.name)).toEqual(['ui-bell-outline', 'art-draft-logo'])
  const processed: string[] = []
  const result = await sync({ ...options, onProgress(event) {
    if (event.stage === 'process' && event.name) {
      processed.push(`${event.regionId}/${event.name}`)
    }
  } })
  expect(processed.sort()).toEqual(['1:1/ui-bell-outline', '1:2/art-draft-logo'])
  expect(result.complete).toBe(true)
  expect(Object.keys(result.json.icons).sort()).toEqual(['art-draft-logo', 'ui-bell-outline'])
  expect(requests.find(url => url.pathname.startsWith('/v1/images/'))!.searchParams.get('ids')).toBe('2:1,2:2')
})

it('checks final names and regional SVG size overrides with inherited height exactly once', async () => {
  const rules: FigmaSourceConfig = {
    ...source,
    regions: {
      '1:1': { ...regions['1:1'], validate: { width: 24, height: 24 } },
      '1:2': { ...regions['1:2'], validate: { name: /^logo-/, width: 24 } },
    },
  }
  const options = { cwd, config: config({ sources: [rules], validate: { name: /^bell/, width: 16, height: 32 } }) }
  const plan = await preflightFigmaNaming(options)
  expect(plan.issues.filter(item => item.stage === 'validation')).toMatchObject([{ regionId: '1:2', name: 'bell-2-2', code: 'FIGMA_NAME_INVALID' }])
  const result = await sync({ ...options, continueOnError: true, dryRun: true })
  expect(result.complete).toBe(false)
  expect(result.issues.filter(item => item.stage === 'validation')).toMatchObject([
    { regionId: '1:2', nodeId: '2:2', message: expect.stringContaining('does not match') },
    { regionId: '1:2', nodeId: '2:2', message: expect.stringContaining('height is 24, expected 32') },
  ])
  await expect(sync(options)).rejects.toThrow('validation failed')
  await expect(readJson('ui/mono.json')).rejects.toMatchObject({ code: 'ENOENT' })
})

it('resolves transformed names together even if the two collection prefixes differ', async () => {
  children = [region('1:1', [icon('2:1', 'Bell')]), region('1:2', [icon('2:2', 'Alert')])]
  const rules: FigmaSourceConfig = {
    ...source,
    naming: { duplicates: 'error' },
    regions: { ...regions, '1:2': { ...regions['1:2'], transform: () => 'Bell' } },
  }
  const plan = await preflightFigmaNaming({ cwd, config: config({ sources: [rules] }) })
  expect(plan.complete).toBe(false)
  expect(plan.issues).toMatchObject([
    { code: 'FIGMA_DUPLICATE_NAME', regionId: '1:1', name: 'bell' },
    { code: 'FIGMA_DUPLICATE_NAME', regionId: '1:2', name: 'bell' },
  ])
})

it('detects overlapping assignments even if only a regional filter accepts the node', async () => {
  children = [region('1:1', [region('1:2', [{ ...icon('2:2', '_Copy'), type: 'INSTANCE' }])])]
  const rules: FigmaSourceConfig = { ...source, regions: { ...regions, '1:2': { ...regions['1:2'], nodeTypes: ['INSTANCE'], skipPrefix: [] } } }
  await expect(sync({ cwd, config: config({ sources: [rules] }), continueOnError: true })).rejects.toMatchObject({
    issues: [{ code: 'FIGMA_REGION_CONFLICT', nodeId: '2:2' }],
  })
  expect(requests).toHaveLength(1)
})

it('re-evaluates captured callback state even for unchanged Figma documents', async () => {
  let enabled = true
  const rules: FigmaSourceConfig = { ...source, regions: { ...regions, '1:2': { ...regions['1:2'], filter: () => enabled } } }
  const options = { cwd, config: config({ sources: [rules] }) }
  await sync(options)
  enabled = false
  expect((await sync(options)).notModified).toBe(false)
  expect((await readJson('brand/original.json')).icons).toEqual({})
})

it('repairs missing and modified regional files before certifying a cache hit', async () => {
  const options = { cwd, config: config() }
  const result = await sync({ ...options, dryRun: true })
  expect(result.files).toEqual([])
  for (const file of ['icons.json', 'ui/mono.json', 'brand/original.json', '.iconctl-names.json', '.iconctl-cache/meta.json']) {
    await expect(readJson(file)).rejects.toMatchObject({ code: 'ENOENT' })
  }
  await sync(options)
  const before = await readJson('brand/original.json')
  await rm(join(cwd, 'brand/original.json'))
  expect((await sync(options)).notModified).toBe(false)
  expect(await readJson('brand/original.json')).toMatchObject({ prefix: before.prefix, icons: before.icons })
  await writeFile(join(cwd, 'brand/original.json'), '{}')
  expect((await sync(options)).notModified).toBe(false)
  expect(await readJson('brand/original.json')).toMatchObject({ prefix: before.prefix, icons: before.icons })
  expect((await sync(options)).notModified).toBe(true)
})

it.each([true, false])('rejects colliding, symlinked, and unowned region outputs (dryRun=%s)', async (dryRun) => {
  const duplicate = config({ sources: [{ ...source, regions: { '1:1': regions['1:1'], '1:2': regions['1:1'] } }] })
  const generated = config({ output: { jsonPackage: 'ui' }, sources: [{ ...source, regions: { ...regions, '1:1': { output: { dir: 'ui', prefix: 'icons' } } } }] })
  for (const invalid of [duplicate, generated, config({ output: { json: 'ui/mono.json' } }), config({ namingManifest: 'brand/original.json' })]) {
    await expect(sync({ cwd, config: invalid, dryRun })).rejects.toThrow('Conflicting output targets')
  }
  const set = emptyIconSet('brand')
  await expect(exportOutputs(set, config(), { cwd, dryRun })).rejects.toThrow('require source data')
  await expect(sync({ cwd, config: config(), iconSet: set, dryRun })).rejects.toThrow('require source data')
  await mkdir(join(cwd, 'ui'))
  await writeFile(join(cwd, 'outside'), 'untouched')
  await symlink(join(cwd, 'outside'), join(cwd, 'ui/mono.json'))
  await expect(sync({ cwd, config: config(), dryRun })).rejects.toThrow('wrong file type')
  expect(await readFile(join(cwd, 'outside'), 'utf8')).toBe('untouched')
  await expect(readJson('icons.json')).rejects.toMatchObject({ code: 'ENOENT' })
})

it('preserves every staged output when a later generator fails', async () => {
  await sync({ cwd, config: config() })
  const snapshot = () => Promise.all(['icons.json', 'ui/mono.json', 'brand/original.json', '.iconctl-cache/meta.json', '.iconctl-names.json'].map(file => readFile(join(cwd, file), 'utf8')))
  const before = await snapshot()
  revision++
  children = [region('1:2', [icon('2:9', 'New')])]
  vi.spyOn(changelog, 'writeChangelog').mockRejectedValueOnce(new Error('Simulated late write failure'))
  await expect(sync({ cwd, config: config({ output: { changelog: 'changelog.md' } }) })).rejects.toThrow('Simulated late write failure')
  expect(await snapshot()).toEqual(before)
})

it.each(['filter', 'transform'])('rejects async %s callbacks', async (key) => {
  const invalid = { ...source, regions: { ...regions, '1:1': { ...regions['1:1'], [key]: async () => true } } }
  await expect(preflightFigmaNaming({ cwd, config: config({ sources: [invalid] }) })).rejects.toThrow('must return')
})

it('rejects legacy colorRegions with migration guidance', () => {
  expect(() => config({ sources: [{ ...source, colorRegions: { '1:1': 'original' } } as FigmaSourceConfig] })).toThrow('replaced by regions')
})

it.each([
  { output: undefined },
  { output: { dir: '', prefix: 'name' } },
  { output: { dir: 'icons', prefix: '../escape' } },
  { nodeTypes: ['GROUP'] },
  { filter: true },
  { transform: 'invalid' },
  { namePrefix: 123 },
  { skipPrefix: [123] },
  { color: true },
  { validate: { width: 0 } },
  { validate: { height: -1 } },
  { validate: { name: '[' } },
])('rejects malformed rules %j', (overrides) => {
  const invalid = { ...regions['1:1'], ...overrides }
  expect(() => config({ sources: [{ ...source, regions: { '1:1': invalid } } as unknown as FigmaSourceConfig] })).toThrow(/Figma region/)
})

it('returns distinct snapshots for repeated prefixes and empty regions even on a first dry-run', async () => {
  children = [region('1:1', [icon('2:1', 'Bell')])]
  const rules = { ...source, regions: { ...regions, '1:2': { output: { dir: 'other', prefix: 'mono' } } } }
  const options = { cwd, config: config({ sources: [rules] }) }
  const dry = await sync({ ...options, dryRun: true })
  expect(dry.files).toEqual([])
  expect(dry.regionSnapshots).toMatchObject([
    { regionId: '1:1', prefix: 'mono', count: 1, json: { icons: { bell: {} } } },
    { regionId: '1:2', prefix: 'mono', count: 0, json: { icons: {} } },
  ])
  const written = await sync(options)
  expect(written.regionSnapshots!.map(item => item.json.icons)).toEqual(dry.regionSnapshots!.map(item => item.json.icons))
  expect(written.namingManifest).toEqual(dry.namingManifest)
  expect((await sync(options)).regionSnapshots).toEqual(written.regionSnapshots)
})
