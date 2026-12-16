import type { IconSet } from '@iconify/tools'
import type { ResolvedIconctlConfig } from './config'
import type { ProgressReporter } from './progress'
import type { ResolvedFigmaRegionConfig } from './sources/types'
import { checkpoint } from './abort'

export interface ValidationIssue {
  name: string
  message: string
}

export interface ValidationResult {
  issues: ValidationIssue[]
}

type ValidationOptions = Pick<ResolvedIconctlConfig, 'validate'>

function validator(iconSet: IconSet, config: ValidationOptions, rules?: ReadonlyMap<string, ResolvedFigmaRegionConfig>) {
  const issues: ValidationIssue[] = []
  const names = new Set<string>()

  const validate = (name: string, type: string) => {
    if (type !== 'icon') {
      return
    }

    if (names.has(name)) {
      issues.push({ name, message: `Duplicate icon name "${name}"` })
    }
    names.add(name)

    const rule = rules?.get(name)?.validate ?? config.validate
    const namePattern = new RegExp(rule.name.source, rule.name.flags)
    if (!namePattern.test(name)) {
      issues.push({
        name,
        message: `Icon name "${name}" does not match ${rule.name}`,
      })
    }

    const svg = iconSet.toSVG(name)
    if (!svg) {
      issues.push({ name, message: `Icon "${name}" is not a valid SVG` })
      return
    }

    const { width, height } = svg.viewBox
    if (rule.width != null && width !== rule.width) {
      issues.push({
        name,
        message: `Icon "${name}" width is ${width}, expected ${rule.width}`,
      })
    }
    if (rule.height != null && height !== rule.height) {
      issues.push({
        name,
        message: `Icon "${name}" height is ${height}, expected ${rule.height}`,
      })
    }
  }
  return { issues, validate }
}

export function formatValidationIssues(issues: ValidationIssue[]): string {
  return issues.map(issue => `- ${issue.name}: ${issue.message}`).join('\n')
}

export function validateIconSet(iconSet: IconSet, config: ValidationOptions): ValidationResult {
  const { issues, validate } = validator(iconSet, config)
  iconSet.forEachSync(validate)
  return { issues }
}

export async function validateIconSetAsync(iconSet: IconSet, config: ValidationOptions, signal?: AbortSignal, report?: ProgressReporter, rules?: ReadonlyMap<string, ResolvedFigmaRegionConfig>): Promise<ValidationResult> {
  const { issues, validate } = validator(iconSet, config, rules)
  const total = iconSet.list(['icon']).length
  let completed = 0
  report?.({ stage: 'validate', completed, total })
  await iconSet.forEach(async (name, type) => {
    await checkpoint(signal)
    validate(name, type)
    if (type === 'icon') {
      report?.({ stage: 'validate', name, completed: ++completed, total })
    }
  })
  await checkpoint(signal)
  return { issues }
}
