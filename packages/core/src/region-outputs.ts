import type { IconSet } from '@iconify/tools'
import type { IconifyJSON } from '@iconify/types'
import type { ResolvedIconctlConfig } from './config'
import type { SyncIssue } from './errors'
import type { IconOrigin } from './sources/load'
import type { LoadedSource, ResolvedFigmaRegionConfig } from './sources/types'
import { blankIconSet } from '@iconify/tools'
import { resolve } from 'pathe'
import { checkpoint } from './abort'
import { IconctlError } from './errors'
import { parseFigmaFileKey } from './file-key'
import { processIconSetAsync } from './process'
import { validateIconSetAsync } from './validate'

export interface FigmaRegionSnapshot {
  sourceIndex: number
  fileKey: string
  regionId: string
  prefix: string
  outputFile: string
  count: number
  json: IconifyJSON
}

export function regionTargets(config: ResolvedIconctlConfig, cwd: string) {
  return config.sources.flatMap((source, sourceIndex) => source.type === 'figma'
    ? Object.values(source.regions ?? {}).map(region => ({
        sourceIndex,
        fileKey: parseFigmaFileKey(source.file),
        regionId: region.id,
        prefix: region.output.prefix,
        outputFile: resolve(cwd, region.output.file),
      }))
    : [])
}

export function regionSnapshots(config: ResolvedIconctlConfig, cwd: string, collections: ReadonlyMap<string, IconifyJSON | undefined>): FigmaRegionSnapshot[] {
  return regionTargets(config, cwd).map((target) => {
    const json = collections.get(target.outputFile)
    if (!json || json.prefix !== target.prefix || !json.icons) {
      throw new IconctlError(`Missing or invalid Figma region output: ${target.outputFile}`)
    }
    return { ...target, count: Object.keys(json.icons).length + Object.keys(json.aliases ?? {}).length, json }
  })
}

export function regionRules(config: ResolvedIconctlConfig, origins: ReadonlyMap<string, IconOrigin>) {
  const rules = new Map<string, ResolvedFigmaRegionConfig>()
  for (const [name, origin] of origins) {
    const source = config.sources[origin.sourceIndex]
    if (source?.type === 'figma' && origin.regionId) {
      rules.set(name, source.regions![origin.regionId]!)
    }
  }
  return rules
}

function copyIcon(from: IconSet, to: IconSet, name: string) {
  const icon = from.resolve(name)
  if (!icon || !to.setIcon(name, icon)) {
    throw new IconctlError(`Could not copy "${name}" into the Figma region output.`)
  }
}

/**
 * Regional collections use the same processed icons and names as the merged
 * output. Only icons shadowed by a later source need separate processing.
 */
export async function buildRegionOutputs(
  config: ResolvedIconctlConfig,
  loaded: readonly LoadedSource[],
  merged: IconSet,
  winners: ReadonlyMap<string, IconOrigin>,
  signal?: AbortSignal,
) {
  const outputs = new Map<string, IconSet>()
  const issues: SyncIssue[] = []
  for (const [sourceIndex, source] of config.sources.entries()) {
    if (source.type !== 'figma' || !source.regions) {
      continue
    }
    const input = loaded[sourceIndex]
    if (!input?.iconSet || !input.iconOrigins) {
      throw new IconctlError('Figma regions require source data. Run sync without supplying a premerged iconSet.')
    }
    const groups = Object.values(source.regions).map(region => ({
      region,
      set: blankIconSet(region.output.prefix),
      shared: [] as string[],
    }))
    const byId = new Map(groups.map(group => [group.region.id, group]))
    for (const [name, origin] of input.iconOrigins) {
      await checkpoint(signal)
      const group = byId.get(origin.regionId!)!
      if (winners.get(name)?.sourceIndex === sourceIndex) {
        if (merged.exists(name)) {
          group.shared.push(name)
        }
      }
      else {
        copyIcon(input.iconSet, group.set, name)
      }
    }
    for (const { region, set, shared } of groups) {
      if (set.count()) {
        const processed = await processIconSetAsync(set, region, signal)
        const validated = await validateIconSetAsync(set, region, signal)
        const origin = (name: string) => ({ sourceType: source.type, sourceIndex, ...input.iconOrigins!.get(name) })
        issues.push(
          ...processed.issues.map(issue => ({ ...issue, ...origin(issue.name) })),
          ...validated.issues.map(issue => ({ ...issue, stage: 'validation' as const, ...origin(issue.name) })),
        )
      }
      for (const name of shared) {
        await checkpoint(signal)
        copyIcon(merged, set, name)
      }
      outputs.set(region.output.file, set)
    }
  }
  return { outputs, issues }
}
