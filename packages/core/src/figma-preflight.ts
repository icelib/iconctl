import type { ResolvedIconctlConfig } from './config'
import type { SyncIssue } from './errors'
import type { FigmaNamingPlan, FigmaNamingPolicy } from './figma-naming-plan'
import type { RequestOptions } from './request-options'
import type { FigmaSourceLoadOptions } from './sources/figma'
import process from 'node:process'
import { resolve } from 'pathe'
import { throwIfAborted } from './abort'
import { IconctlError } from './errors'
import { readPreviousIconJson } from './export'
import { namingManifestPath, readFigmaNamingManifest, resolveFigmaNamingPolicy, usesFigmaNamingManifest } from './figma-naming-plan'
import { regionTargets } from './region-outputs'
import { resolveRequestOptions } from './request-options'
import { loadSources } from './sources/load'

export interface FigmaNamingPreflightOptions extends RequestOptions {
  config: ResolvedIconctlConfig
  cwd?: string
  signal?: AbortSignal
  env?: NodeJS.Dict<string>
  figmaAuthProvider?: FigmaSourceLoadOptions['authProvider']
}

export interface FigmaNamingPreflightResult {
  complete: boolean
  naming: FigmaNamingPlan[]
  namingPolicy?: FigmaNamingPolicy
  issues: SyncIssue[]
  publicNames: { added: string[], removed: string[], deletionsReliable: boolean }
  regions: { sourceIndex: number, fileKey: string, regionId: string, count: number, prefix: string, outputFile: string }[]
  files: string[]
}

/** Only reads Figma documents. Authentication and transport caches may update. */
export async function preflightFigmaNaming(options: FigmaNamingPreflightOptions): Promise<FigmaNamingPreflightResult> {
  throwIfAborted(options.signal)
  const namingPolicy = resolveFigmaNamingPolicy(options.config)
  if (!namingPolicy) {
    throw new IconctlError('Naming preflight requires at least one Figma source.')
  }
  const cwd = options.cwd ?? process.cwd()
  const manifest = usesFigmaNamingManifest(options.config)
    ? await readFigmaNamingManifest(namingManifestPath(options.config, cwd))
    : undefined
  const loaded = await loadSources({
    ...options,
    ...resolveRequestOptions(options),
    cwd,
    namingOnly: true,
    ...(manifest ? { namingManifest: manifest } : {}),
  })
  const naming = loaded.flatMap(source => source.namingPlan ? [source.namingPlan] : [])
  const issues = loaded.flatMap(source => source.issues ?? [])
  for (const plan of naming) {
    if (!plan.mappings.some(mapping => mapping.name !== undefined)
      && !issues.some(issue => issue.sourceIndex === plan.sourceIndex && issue.severity !== 'warning')) {
      issues.push({
        name: '(source)',
        message: 'No eligible Figma icon nodes were found. Check pages, node IDs, layer types and naming filters.',
        stage: 'import',
        code: 'FIGMA_NO_ICON_CANDIDATES',
        severity: 'error',
        sourceType: 'figma',
        sourceIndex: plan.sourceIndex,
        fileKey: plan.fileKey,
      })
    }
    const source = options.config.sources[plan.sourceIndex]
    for (const mapping of plan.mappings) {
      if (mapping.name === undefined) {
        continue
      }
      const region = source?.type === 'figma' && mapping.regionId ? source.regions?.[mapping.regionId] : undefined
      const validation = region?.validate ?? options.config.validate
      const pattern = new RegExp(validation.name.source, validation.name.flags)
      if (!pattern.test(mapping.name)) {
        issues.push({
          name: mapping.name,
          message: 'Icon name does not match the configured validation pattern.',
          stage: 'validation',
          code: 'FIGMA_NAME_INVALID',
          severity: 'error',
          sourceType: 'figma',
          sourceIndex: plan.sourceIndex,
          fileKey: plan.fileKey,
          nodeId: mapping.nodeId,
          ...(mapping.regionId ? { regionId: mapping.regionId } : {}),
          originalName: mapping.originalName,
          normalizedName: mapping.baseName,
          parentPath: mapping.parentPath,
          figmaUrl: mapping.figmaUrl,
        })
      }
    }
  }
  const complete = issues.every(issue => issue.severity === 'warning')
  const deletionsReliable = complete && options.config.sources.every(source => source.type === 'figma')
  const previous = await readPreviousIconJson(resolve(cwd, options.config.output.json))
  const previousNames = new Set([...Object.keys(previous?.icons ?? {}), ...Object.keys(previous?.aliases ?? {})])
  const currentNames = new Set(naming.flatMap(plan => plan.mappings.flatMap(mapping => mapping.name === undefined ? [] : [mapping.name])))
  const counts = new Map<number, Map<string, number>>()
  for (const plan of naming) {
    const byRegion = new Map<string, number>()
    for (const { regionId } of plan.mappings) {
      if (regionId) {
        byRegion.set(regionId, (byRegion.get(regionId) ?? 0) + 1)
      }
    }
    counts.set(plan.sourceIndex, byRegion)
  }
  const regions = regionTargets(options.config, cwd).map(target => ({
    ...target,
    count: counts.get(target.sourceIndex)?.get(target.regionId) ?? 0,
  }))
  throwIfAborted(options.signal)
  return {
    complete,
    namingPolicy,
    naming,
    issues,
    regions,
    publicNames: {
      added: [...currentNames].filter(name => !previousNames.has(name)).sort(),
      removed: deletionsReliable ? [...previousNames].filter(name => !currentNames.has(name)).sort() : [],
      deletionsReliable,
    },
    files: [],
  }
}
