import type { FigmaIconNodeType, FigmaNodeFilter, FigmaRegionConfig, ResolvedFigmaRegionConfig, ResolvedSourceConfig, SourceConfig } from './sources/types'
import { join } from 'pathe'
import { IconctlError } from './errors'
import { parseMastergoRef } from './sources/mastergo'

export interface JsonPackageOutputConfig {
  dir: string
  name?: string
  package?: Record<string, unknown>
  clean?: boolean
}

export interface IconctlOutputConfig {
  json?: string
  svg?: string
  sprite?: string
  jsonPackage?: string | JsonPackageOutputConfig
  types?: string
  preview?: string
  changelog?: string
}

export interface IconctlValidateConfig {
  width?: number
  height?: number
  name?: string | RegExp
  skipPrefix?: string[]
}

export interface IconctlConfig {
  prefix: string
  sources: SourceConfig[]
  cacheDir?: string
  /** Reviewable Figma node/name ownership, separate from disposable caches. */
  namingManifest?: string
  /** Remove saved assignments for configured source-named Figma identities after a complete sync. */
  pruneNamingManifest?: boolean
  color?: string | false
  output?: IconctlOutputConfig
  validate?: IconctlValidateConfig
}

export interface ResolvedIconctlConfig {
  prefix: string
  sources: ResolvedSourceConfig[]
  cacheDir: string
  namingManifest?: string
  /** Remove saved assignments for configured source-named Figma identities after a complete sync. */
  pruneNamingManifest?: boolean
  color: string | false
  output: Required<Pick<IconctlOutputConfig, 'json'>> & Omit<IconctlOutputConfig, 'jsonPackage'> & {
    jsonPackage?: JsonPackageOutputConfig
  }
  validate: {
    width?: number
    height?: number
    name: RegExp
    skipPrefix: string[]
  }
  configFile?: string
}

const defaultNamePattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export function resolveValidation(config: IconctlValidateConfig = {}): ResolvedIconctlConfig['validate'] {
  return {
    name: config.name instanceof RegExp ? config.name : new RegExp(config.name ?? defaultNamePattern.source),
    skipPrefix: config.skipPrefix ?? ['_', '.'],
    ...(config.width != null ? { width: config.width } : {}),
    ...(config.height != null ? { height: config.height } : {}),
  }
}

export function defineConfig<T extends IconctlConfig>(config: T): T {
  return config
}

export function resolveJsonPackage(prefix: string, value: string | JsonPackageOutputConfig): JsonPackageOutputConfig {
  if (typeof value === 'string') {
    const dir = value.trim()
    if (!dir) {
      throw new IconctlError('iconctl jsonPackage is empty')
    }
    return {
      dir,
      name: `@iconify-json/${prefix}`,
      clean: true,
    }
  }
  const dir = value.dir?.trim()
  if (!dir) {
    throw new IconctlError('iconctl jsonPackage is missing `dir`')
  }
  const resolved: JsonPackageOutputConfig = {
    dir,
    name: value.name?.trim() || `@iconify-json/${prefix}`,
    clean: value.clean !== false,
  }
  if (value.package) {
    resolved.package = value.package
  }
  return resolved
}

function validNodeTypes(value: unknown): value is FigmaIconNodeType[] {
  return Array.isArray(value) && value.length > 0
    && value.every(type => type === 'COMPONENT' || type === 'INSTANCE' || type === 'FRAME')
}

function validFilter(value: unknown): value is FigmaNodeFilter {
  return typeof value === 'function'
}

function resolveFigmaRegion(
  id: string,
  region: FigmaRegionConfig,
  source: Extract<SourceConfig, { type: 'figma' }>,
  globalColor: string | false,
  globalValidate: ResolvedIconctlConfig['validate'],
): ResolvedFigmaRegionConfig {
  if (!region || typeof region !== 'object' || Array.isArray(region)) {
    throw new IconctlError(`Invalid Figma region "${id}". Expected a rule object.`)
  }
  if (region.color !== undefined && region.color !== false && (typeof region.color !== 'string' || !region.color.trim())) {
    throw new IconctlError(`Figma region "${id}" color must be a nonempty string or false.`)
  }
  if (region.namePrefix !== undefined && typeof region.namePrefix !== 'string') {
    throw new IconctlError(`Figma region "${id}" namePrefix must be a string.`)
  }
  if (region.skipPrefix !== undefined && (!Array.isArray(region.skipPrefix) || region.skipPrefix.some(prefix => typeof prefix !== 'string'))) {
    throw new IconctlError(`Figma region "${id}" skipPrefix must be an array of strings.`)
  }
  if (region.nodeTypes !== undefined && !validNodeTypes(region.nodeTypes)) {
    throw new IconctlError(`Figma region "${id}" nodeTypes must contain COMPONENT, INSTANCE or FRAME.`)
  }
  if (region.filter !== undefined && !validFilter(region.filter)) {
    throw new IconctlError(`Figma region "${id}" filter must be a function.`)
  }
  if (region.transform !== undefined && typeof region.transform !== 'function') {
    throw new IconctlError(`Figma region "${id}" transform must be a function.`)
  }
  if (!region.output || typeof region.output !== 'object' || Array.isArray(region.output)) {
    throw new IconctlError(`Figma region "${id}" requires output.dir and output.prefix.`)
  }
  const dir = typeof region.output.dir === 'string' ? region.output.dir.trim() : ''
  const prefix = typeof region.output.prefix === 'string' ? region.output.prefix.trim() : ''
  if (!dir || !defaultNamePattern.test(prefix)) {
    throw new IconctlError(`Figma region "${id}" output requires a directory and a lowercase, hyphen-separated collection prefix.`)
  }
  const regionValidate = region.validate
  if (regionValidate !== undefined && (!regionValidate || typeof regionValidate !== 'object' || Array.isArray(regionValidate))) {
    throw new IconctlError(`Figma region "${id}" validate must be an object.`)
  }
  for (const field of ['width', 'height'] as const) {
    const size = regionValidate?.[field]
    if (size !== undefined && (!Number.isFinite(size) || size <= 0)) {
      throw new IconctlError(`Figma region "${id}" validate.${field} must be a finite positive number.`)
    }
  }
  const name = regionValidate?.name
  if (name !== undefined && !(name instanceof RegExp) && typeof name !== 'string') {
    throw new IconctlError(`Figma region "${id}" validate.name must be a regular expression or string.`)
  }
  const skipPrefix = [...(region.skipPrefix ?? globalValidate.skipPrefix)]
  let validate: ResolvedIconctlConfig['validate']
  try {
    validate = resolveValidation({ ...globalValidate, ...regionValidate, skipPrefix })
  }
  catch (cause) {
    throw new IconctlError(`Figma region "${id}" has an invalid validate.name pattern.`, { cause })
  }
  const nodeTypes = region.nodeTypes ?? source.nodeTypes
  const filter = region.filter ?? source.filter
  const transform = region.transform ?? source.naming?.transform
  return {
    id,
    color: region.color === undefined ? globalColor : region.color,
    namePrefix: region.namePrefix?.trim() ?? source.naming?.prefix?.trim() ?? '',
    skipPrefix,
    ...(nodeTypes ? { nodeTypes: [...nodeTypes] } : {}),
    ...(filter ? { filter } : {}),
    ...(transform ? { transform } : {}),
    output: { dir, prefix, file: join(dir, `${prefix}.json`) },
    validate,
  }
}

function resolveFigmaSource(
  source: Extract<SourceConfig, { type: 'figma' }>,
  globalColor: string | false,
  globalValidate: ResolvedIconctlConfig['validate'],
): Extract<ResolvedSourceConfig, { type: 'figma' }> {
  if (!source.file?.trim()) {
    throw new IconctlError('iconctl figma source is missing `file`')
  }
  if ('colorRegions' in source && source.colorRegions !== undefined) {
    throw new IconctlError('Figma colorRegions was replaced by regions. Migrate each ancestor ID to a regions entry with color and output rules.')
  }
  const resolved: Extract<ResolvedSourceConfig, { type: 'figma' }> = {
    type: 'figma',
    file: source.file.trim(),
    depth: source.depth ?? 3,
  }
  if (source.pages) {
    resolved.pages = source.pages
  }
  if (source.ids) {
    resolved.ids = source.ids
  }
  if (source.token) {
    resolved.token = source.token
  }
  if (source.nodeTypes !== undefined) {
    if (!validNodeTypes(source.nodeTypes)) {
      throw new IconctlError('Figma nodeTypes must contain COMPONENT, INSTANCE or FRAME.')
    }
    resolved.nodeTypes = [...source.nodeTypes]
  }
  if (source.filter !== undefined) {
    if (!validFilter(source.filter)) {
      throw new IconctlError('Figma filter must be a function.')
    }
    resolved.filter = source.filter
  }
  if (source.iconNameForNode) {
    resolved.iconNameForNode = source.iconNameForNode
  }
  if (source.naming !== undefined) {
    const naming = source.naming
    if (!naming || typeof naming !== 'object' || Array.isArray(naming)
      || (naming.duplicates !== undefined && !['error', 'suffix-node-id'].includes(naming.duplicates))
      || (naming.preserveNames !== undefined && typeof naming.preserveNames !== 'boolean')
      || (naming.namespace !== undefined && (typeof naming.namespace !== 'string' || !naming.namespace.trim()))
      || (naming.prefix !== undefined && typeof naming.prefix !== 'string')
      || (naming.transform !== undefined && typeof naming.transform !== 'function')) {
      throw new IconctlError('Invalid Figma naming options: use duplicates "error" or "suffix-node-id", boolean preserveNames, string prefix, a nonempty namespace and a transform function.')
    }
    if (source.iconNameForNode && naming.transform) {
      throw new IconctlError('Use either legacy iconNameForNode or naming.transform, not both.')
    }
    resolved.naming = { ...naming, ...(naming.namespace ? { namespace: naming.namespace.trim() } : {}), ...(naming.prefix !== undefined ? { prefix: naming.prefix.trim() } : {}) }
  }
  if (source.regions !== undefined) {
    if (!source.regions || typeof source.regions !== 'object' || Array.isArray(source.regions) || !Object.keys(source.regions).length) {
      throw new IconctlError('Figma regions must map ancestor IDs to rule objects.')
    }
    resolved.regions = Object.fromEntries(Object.entries(source.regions).map(([id, region]) => {
      if (!id || id.trim() !== id) {
        throw new IconctlError('Figma region IDs must be nonempty and trimmed.')
      }
      return [id, resolveFigmaRegion(id, region, source, globalColor, globalValidate)]
    }))
  }
  if (source.iconNameForNode && (source.nodeTypes || source.filter || source.naming?.prefix
    || Object.values(source.regions ?? {}).some(rule => rule.transform || rule.filter || rule.nodeTypes || rule.skipPrefix || rule.namePrefix))) {
    throw new IconctlError('Legacy iconNameForNode owns node selection and names. Use filter and transform instead when configuring regional naming and filters.')
  }
  return resolved
}

function resolveSource(source: SourceConfig, color: string | false, validate: ResolvedIconctlConfig['validate']): ResolvedSourceConfig {
  switch (source.type) {
    case 'iconify': {
      const file = typeof source.file === 'string' ? source.file.trim() : ''
      const url = typeof source.url === 'string' ? source.url.trim() : ''
      if ((file && url) || (!file && !url)) {
        throw new IconctlError('iconctl iconify source needs exactly one of `file` or `url`')
      }
      if (file && /^[a-z][\w+.-]*:\/\//i.test(file)) {
        throw new IconctlError('iconctl iconify `file` must be a local path; use `url` for a remote collection')
      }
      if (url) {
        try {
          const parsed = new URL(url)
          if (parsed.protocol !== 'https:' || parsed.username || parsed.password || !parsed.hostname) {
            throw new Error('invalid')
          }
        }
        catch {
          throw new IconctlError('iconctl iconify `url` must be an HTTPS URL without credentials')
        }
      }
      if (source.include !== undefined && (!Array.isArray(source.include) || source.include.some(name => typeof name !== 'string' || !name))) {
        throw new IconctlError('iconctl iconify `include` must be an array of nonempty icon names')
      }
      if (source.namePrefix !== undefined && typeof source.namePrefix !== 'string') {
        throw new IconctlError('iconctl iconify `namePrefix` must be a string')
      }
      return {
        type: 'iconify',
        ...(file ? { file } : { url }),
        namePrefix: source.namePrefix ?? '',
        ...(source.include !== undefined ? { include: [...new Set(source.include)] } : {}),
      }
    }
    case 'directory': {
      if (!source.dir?.trim()) {
        throw new IconctlError('iconctl directory source is missing `dir`')
      }
      return { type: 'directory', dir: source.dir.trim() }
    }
    case 'figma':
      return resolveFigmaSource(source, color, validate)
    case 'mastergo': {
      const ref = parseMastergoRef(source)
      const resolved: Extract<ResolvedSourceConfig, { type: 'mastergo' }> = {
        type: 'mastergo',
        fileId: ref.fileId,
        layerId: ref.layerId,
        baseUrl: source.baseUrl?.trim() || 'https://mastergo.com',
      }
      if (source.token) {
        resolved.token = source.token
      }
      return resolved
    }
    case 'jsdesign': {
      if (!source.dir?.trim() && !source.file?.trim()) {
        throw new IconctlError('iconctl jsdesign source needs `dir` (exported SVG folder) or `file`')
      }
      const resolved: Extract<ResolvedSourceConfig, { type: 'jsdesign' }> = { type: 'jsdesign' }
      if (source.dir?.trim()) {
        resolved.dir = source.dir.trim()
      }
      if (source.file?.trim()) {
        resolved.file = source.file.trim()
      }
      if (source.token) {
        resolved.token = source.token
      }
      return resolved
    }
    case 'iconfont': {
      if (!source.url?.trim() && !source.dir?.trim()) {
        throw new IconctlError('iconctl iconfont source needs `url` or `dir`')
      }
      const resolved: Extract<ResolvedSourceConfig, { type: 'iconfont' }> = {
        type: 'iconfont',
        stripPrefix: source.stripPrefix ?? 'icon-',
      }
      if (source.url?.trim()) {
        resolved.url = source.url.trim()
      }
      if (source.dir?.trim()) {
        resolved.dir = source.dir.trim()
      }
      return resolved
    }
  }
}

export function resolveConfig(config: IconctlConfig, configFile?: string): ResolvedIconctlConfig {
  if (!config.prefix?.trim()) {
    throw new IconctlError('iconctl config is missing `prefix`')
  }
  if (!config.sources?.length) {
    throw new IconctlError('iconctl config is missing `sources`')
  }

  const output: ResolvedIconctlConfig['output'] = {
    json: config.output?.json ?? 'icons.json',
  }
  if (config.output?.svg) {
    output.svg = config.output.svg
  }
  if (config.output?.sprite) {
    output.sprite = config.output.sprite
  }
  if (config.output?.jsonPackage) {
    output.jsonPackage = resolveJsonPackage(config.prefix, config.output.jsonPackage)
  }
  if (config.output?.types) {
    output.types = config.output.types
  }
  if (config.output?.preview) {
    output.preview = config.output.preview
  }
  if (config.output?.changelog) {
    output.changelog = config.output.changelog
  }

  const validate = resolveValidation(config.validate)

  const color = config.color === undefined ? 'currentColor' : config.color
  const resolved: ResolvedIconctlConfig = {
    prefix: config.prefix.trim(),
    sources: config.sources.map(source => resolveSource(source, color, validate)),
    cacheDir: config.cacheDir ?? '.iconctl-cache',
    color,
    output,
    validate,
  }
  if (configFile) {
    resolved.configFile = configFile
  }
  if (config.pruneNamingManifest !== undefined) {
    if (typeof config.pruneNamingManifest !== 'boolean') {
      throw new IconctlError('iconctl pruneNamingManifest must be a boolean')
    }
    resolved.pruneNamingManifest = config.pruneNamingManifest
  }
  if (config.namingManifest !== undefined) {
    if (typeof config.namingManifest !== 'string' || !config.namingManifest.trim()) {
      throw new IconctlError('iconctl namingManifest must be a nonempty local path')
    }
    resolved.namingManifest = config.namingManifest.trim()
  }
  return resolved
}
