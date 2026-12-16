import type { FigmaSourceConfig, IconctlConfig } from '../src'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { preflightFigmaNaming, resolveConfig, sync } from '../src'

const colorRegions = { '1:1': 'monochrome', '1:2': 'original' } as const
const source: FigmaSourceConfig = { type: 'figma', file: 'AbCdEfGhIjKlMnOpQrStUv', token: 'fixture', colorRegions, naming: { duplicates: 'suffix-node-id' } }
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
  vi.unstubAllGlobals()
  await rm(cwd, { recursive: true, force: true })
})

it('descends into region frames and applies different policies to identical paints after disambiguation', async () => {
  const options = { cwd, config: config() }
  const plan = await preflightFigmaNaming(options)
  expect(plan.complete).toBe(true)
  expect(plan.naming[0]!.mappings).toMatchObject([
    { nodeId: '2:1', name: 'bell', colorMode: 'monochrome' },
    { nodeId: '2:2', name: 'bell-2-2', colorMode: 'original' },
  ])
  expect(requests).toHaveLength(1)
  const result = await sync(options)
  expect(result.naming).toEqual(plan.naming)
  expect(result.json.icons['bell']!.body).toContain('fill="currentColor"')
  expect(result.json.icons['bell']!.body).toContain('stroke="currentColor"')
  expect(result.json.icons['bell-2-2']!.body).toContain('#123456')
  expect(result.json.icons['bell-2-2']!.body).toContain('#654321')
  const cached = await sync(options)
  expect(cached.notModified).toBe(true)
  expect(cached.naming![0]!.mappings.map(item => item.colorMode)).toEqual(['monochrome', 'original'])
  const changed = await sync({ cwd, config: config({ sources: [{ ...source, colorRegions: { '1:1': 'original', '1:2': 'monochrome' } }] }) })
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
  const snapshot = () => Promise.all(['icons.json', '.iconctl-names.json'].map(file => readFile(join(cwd, file), 'utf8')))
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
    { code: 'FIGMA_COLOR_REGION_MISSING', nodeId: '2:7', name: 'loose', severity: 'error', sourceIndex: 0 },
    { code: 'FIGMA_COLOR_REGION_CONFLICT', nodeId: '2:6', name: 'nested', severity: 'error', sourceIndex: 0 },
  ])
  await expect(sync({ ...options, continueOnError: true })).rejects.toMatchObject({ issues: plan.issues })
  expect(requests.every(url => url.pathname.startsWith('/v1/files/'))).toBe(true)
  expect(await snapshot()).toEqual(before)
})

it('respects custom color, disabled normalization and later sources that replace a Figma icon', async () => {
  const disabled = await sync({ cwd, config: config({ color: false }), dryRun: true })
  expect(disabled.json.icons['bell']!.body).toContain('#123456')
  const custom = await sync({ cwd, config: config({ color: '#456789' }), dryRun: true })
  expect(custom.json.icons['bell-2-2']!.body).toContain('#456789')
  expect(custom.json.icons['bell-2-2']!.body).not.toContain('#123456')
  await mkdir(join(cwd, 'local'))
  await writeFile(join(cwd, 'local/bell-2-2.svg'), `<svg viewBox="0 0 24 24">${solid}</svg>`)
  const mixed = await sync({ cwd, config: config({ sources: [source, { type: 'directory', dir: 'local' }] }), dryRun: true })
  expect(mixed.json.icons['bell-2-2']!.body).toContain('currentColor')
})

it.each([null, [], {}, { '1:1': 'guess' }, { ' ': 'original' }])('rejects invalid region settings %j', (invalid) => {
  expect(() => config({ sources: [{ ...source, colorRegions: invalid } as unknown as FigmaSourceConfig] })).toThrow('colorRegions')
})
