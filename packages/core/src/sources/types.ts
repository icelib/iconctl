import type { IconSet } from '@iconify/tools'
import type { FigmaImportNodeFilter } from '@iconify/tools/lib/import/figma/types/nodes'
import type { SyncIssue } from '../errors'
import type { FigmaNameEntry } from '../figma-naming'
import type { FigmaNamingPlan } from '../figma-naming-plan'
import type { FigmaIconNodeType, FigmaNameTransform, FigmaNamingNode, FigmaNamingOptions } from '../naming'

export type FigmaRegionColor = string | false
export type { FigmaIconNodeType } from '../naming'
export type FigmaNodeFilter = (node: FigmaNamingNode, name: string) => boolean

export interface FigmaRegionOutputConfig {
  /** Directory that receives `<prefix>.json`. */
  dir: string
  /** Iconify collection prefix and generated JSON filename. */
  prefix: string
}

export interface FigmaRegionConfig {
  color?: FigmaRegionColor
  namePrefix?: string
  skipPrefix?: string[]
  nodeTypes?: FigmaIconNodeType[]
  filter?: FigmaNodeFilter
  transform?: FigmaNameTransform
  validate?: {
    width?: number
    height?: number
    name?: string | RegExp
  }
  output: FigmaRegionOutputConfig
}

export interface ResolvedFigmaRegionConfig extends Omit<FigmaRegionConfig, 'color' | 'output' | 'validate' | 'namePrefix' | 'skipPrefix'> {
  id: string
  color: FigmaRegionColor
  namePrefix: string
  skipPrefix: string[]
  output: FigmaRegionOutputConfig & { file: string }
  validate: {
    width?: number
    height?: number
    name: RegExp
    skipPrefix: string[]
  }
}

export interface FigmaSourceConfig {
  type: 'figma'
  file: string
  pages?: string[]
  depth?: number
  ids?: string[]
  token?: string
  /** Apply independent import, processing, validation and JSON output rules by ancestor node ID. */
  regions?: Record<string, FigmaRegionConfig>
  nodeTypes?: FigmaIconNodeType[]
  filter?: FigmaNodeFilter
  iconNameForNode?: FigmaImportNodeFilter
  naming?: FigmaNamingOptions
}

export interface DirectorySourceConfig {
  type: 'directory'
  dir: string
}

export interface IconifySourceConfig {
  type: 'iconify'
  /** Local collection path. Exactly one of `file` and `url` is required. */
  file?: string
  /** HTTPS collection endpoint. Exactly one of `file` and `url` is required. */
  url?: string
  include?: string[]
  namePrefix?: string
}

export interface MastergoSourceConfig {
  type: 'mastergo'
  file?: string
  fileId?: string
  layerId?: string
  token?: string
  baseUrl?: string
}

export interface JsdesignSourceConfig {
  type: 'jsdesign'
  file?: string
  dir?: string
  token?: string
}

export interface IconfontSourceConfig {
  type: 'iconfont'
  url?: string
  dir?: string
  stripPrefix?: string
}

export type SourceConfig
  = | FigmaSourceConfig
    | DirectorySourceConfig
    | MastergoSourceConfig
    | JsdesignSourceConfig
    | IconfontSourceConfig
    | IconifySourceConfig

export interface ResolvedFigmaSourceConfig {
  type: 'figma'
  file: string
  pages?: string[]
  depth: number
  ids?: string[]
  token?: string
  regions?: Record<string, ResolvedFigmaRegionConfig>
  nodeTypes?: FigmaIconNodeType[]
  filter?: FigmaNodeFilter
  iconNameForNode?: FigmaImportNodeFilter
  naming?: FigmaNamingOptions
}

export interface ResolvedDirectorySourceConfig {
  type: 'directory'
  dir: string
}

export interface ResolvedIconifySourceConfig {
  type: 'iconify'
  file?: string
  url?: string
  include?: string[]
  namePrefix: string
}

export interface ResolvedMastergoSourceConfig {
  type: 'mastergo'
  fileId: string
  layerId: string
  token?: string
  baseUrl: string
}

export interface ResolvedJsdesignSourceConfig {
  type: 'jsdesign'
  file?: string
  dir?: string
  token?: string
}

export interface ResolvedIconfontSourceConfig {
  type: 'iconfont'
  url?: string
  dir?: string
  stripPrefix: string
}

export type ResolvedSourceConfig
  = | ResolvedFigmaSourceConfig
    | ResolvedDirectorySourceConfig
    | ResolvedMastergoSourceConfig
    | ResolvedJsdesignSourceConfig
    | ResolvedIconfontSourceConfig
    | ResolvedIconifySourceConfig

export interface LoadedSource {
  namingPlan?: FigmaNamingPlan
  namingSourceKey?: string
  namingEntries?: Record<string, FigmaNameEntry>
  issues?: SyncIssue[]
  type: SourceConfig['type']
  iconSet?: IconSet
  /** Coordinates and region ownership of the last successfully imported icon for each final name. */
  iconOrigins?: Map<string, { fileKey: string, nodeId: string, regionId?: string }>
  notModified: boolean
  fileKey?: string
  fileVersion?: string
  lastModified?: string
  failures?: { name: string, message: string }[]
}
