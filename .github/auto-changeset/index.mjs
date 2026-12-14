import fs from 'node:fs/promises'
import process from 'node:process'
import { createGitHubClient } from './github.mjs'
import { changedChangesets, isReleaseBranch, publishablePackagesForFiles } from './packages.mjs'

export { isPublishableManifest, isReleaseBranch } from './packages.mjs'

const CHANGESET_MARKER = '<!-- repoctl-auto-changeset -->'

export function releaseLevel(labels = []) {
  const names = labels.map(label => typeof label === 'string' ? label : label.name)
  if (names.includes('release:major')) {
    return 'major'
  }
  if (names.includes('release:minor')) {
    return 'minor'
  }
  return 'patch'
}

export function renderChangeset({ packages, level = 'patch', number, title }) {
  const frontmatter = packages
    .slice()
    .sort((a, b) => a.localeCompare(b))
    .map(name => `${/^[\w.-]+$/.test(name) ? name : JSON.stringify(name)}: ${level}`)
    .join('\n')
  const summary = title.replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim()
  return `---\n${frontmatter}\n---\n\n${summary} (#${number})\n`
}

export function changesetPath(number) {
  return `.changeset/auto-pr-${number}.md`
}

export function hasChangeset(files) {
  return changedChangesets(files).length > 0
}

function hasManualChangeset(files, generatedPath) {
  return changedChangesets(files).some(filename => filename !== generatedPath)
}

async function manifestsForFiles(client, files, ref) {
  return publishablePackagesForFiles(files, path => client.getContent(path, ref))
}

async function commitChangesets(client, branch, baseSha, entries) {
  const commit = await client.getCommit(baseSha)
  const tree = []
  for (const entry of entries) {
    const blob = await client.createBlob(entry.content)
    tree.push({ path: entry.path, mode: '100644', type: 'blob', sha: blob.sha })
  }
  const nextTree = await client.createTree(commit.tree.sha, tree)
  const nextCommit = await client.createCommit('chore(release): add automated changesets', nextTree.sha, [baseSha])
  await client.updateRef(branch, nextCommit.sha)
  return nextCommit.sha
}

async function commentFork(client, number) {
  const comments = await client.listComments(number)
  if (comments.some(comment => comment.body?.includes(CHANGESET_MARKER))) {
    return false
  }
  await client.createComment(number, `${CHANGESET_MARKER}\nThis PR changes a publishable package. Please add a .changeset/*.md release intent before merging. You can run pnpm change locally.`)
  return true
}

async function prepareEntry(client, pullRequest, files) {
  const path = changesetPath(pullRequest.number)
  if (pullRequest.draft || isReleaseBranch(pullRequest.head.ref) || hasManualChangeset(files, path)) {
    return undefined
  }
  const packages = await manifestsForFiles(client, files, pullRequest.head.sha)
  if (!packages.length) {
    return undefined
  }
  const level = releaseLevel(pullRequest.labels)
  const content = renderChangeset({ packages, level, number: pullRequest.number, title: pullRequest.title })
  const existing = await client.getContent(path, pullRequest.head.sha)
  if (existing && !['patch', 'minor', 'major'].some(candidate => existing === renderChangeset({ packages, level: candidate, number: pullRequest.number, title: pullRequest.title }))) {
    return undefined
  }
  if (existing === content) {
    return undefined
  }
  return {
    path,
    content,
  }
}

// Resolve the triggering head using GitHub metadata only. Fork runs may omit pull_requests.
export async function processWorkflowRun(client, run) {
  const repository = run?.head_repository?.full_name
  if (run?.event !== 'pull_request' || run.conclusion !== 'success'
    || run.path !== '.github/workflows/release-intent-request.yml'
    || !repository || !run.head_branch || !/^[a-f\d]{40}$/u.test(run.head_sha)) {
    throw new Error('Invalid release intent request')
  }
  const pulls = await client.listIntentPullRequests(repository.split('/')[0], run.head_branch)
  const matches = pulls.filter(pr => pr.head.repo?.full_name === repository
    && pr.head.sha === run.head_sha && pr.head.ref === run.head_branch)
  if (matches.length !== 1) {
    return { action: 'skipped', reason: 'No unique open PR for this revision' }
  }
  return processPullRequest(client, matches[0].number, { expectedHeadSha: run.head_sha, expectedRepository: repository, expectedBranch: run.head_branch })
}

export async function processPullRequest(client, number, { expectedHeadSha, expectedRepository, expectedBranch } = {}) {
  const pullRequest = await client.getPullRequest(number)
  if (expectedRepository && (pullRequest.state !== 'open' || pullRequest.base.ref !== 'main'
    || pullRequest.base.repo.full_name !== client.repository || pullRequest.head.repo?.full_name !== expectedRepository
    || pullRequest.head.ref !== expectedBranch || (expectedRepository === client.repository && expectedBranch === 'main'))) {
    return { action: 'skipped', number }
  }
  if (expectedHeadSha && pullRequest.head.sha !== expectedHeadSha) {
    throw new Error('PR head changed before release intent preparation; approve the latest run.')
  }
  const files = await client.getPullRequestFiles(number)
  const entry = await prepareEntry(client, pullRequest, files)
  if (!entry) {
    return { action: 'skipped', number }
  }
  const repository = pullRequest.base.repo.full_name
  if (pullRequest.head.repo.full_name !== repository) {
    await commentFork(client, number)
    return { action: 'commented', number }
  }
  const ref = await client.getRef(`heads/${pullRequest.head.ref}`)
  if (ref.object.sha !== pullRequest.head.sha) {
    throw new Error('PR head changed while preparing its release intent; retry the latest run.')
  }
  const sha = await commitChangesets(client, pullRequest.head.ref, pullRequest.head.sha, [entry])
  return { action: 'committed', number, path: entry.path, sha }
}

export async function backfillPullRequests(client, numbers, { runId = `${Date.now()}` } = {}) {
  const baseRef = await client.getRef('heads/main')
  const entries = []
  const seen = new Set()
  const results = []
  for (const number of numbers) {
    const pullRequest = await client.getPullRequest(number)
    if (!pullRequest.merged_at || pullRequest.base.ref !== 'main') {
      results.push({ action: 'skipped', number })
      continue
    }
    const files = await client.getPullRequestFiles(number)
    const path = changesetPath(number)
    if (hasChangeset(files) || seen.has(path) || await client.getContent(path, baseRef.object.sha)) {
      results.push({ action: 'skipped', number })
      continue
    }
    // Backfilled intents must refer to packages that still exist on main.
    const packages = await manifestsForFiles(client, files, baseRef.object.sha)
    if (!packages.length) {
      results.push({ action: 'skipped', number })
      continue
    }
    seen.add(path)
    entries.push({
      path,
      content: renderChangeset({ packages, level: releaseLevel(pullRequest.labels), number, title: pullRequest.title }),
    })
    results.push({ action: 'planned', number, path })
  }
  if (!entries.length) {
    return { results, pullRequest: undefined }
  }
  const branch = `automation/changeset-backfill-${runId}`
  await client.createBranch(branch, baseRef.object.sha)
  await commitChangesets(client, branch, baseRef.object.sha, entries)
  const created = await client.createPullRequest({
    base: 'main',
    head: branch,
    title: `chore(release): backfill changesets (${numbers.map(number => `#${number}`).join(', ')})`,
    body: `This PR backfills automated release intents for merged PRs.\n\n${entries.map(entry => `- ${entry.path}`).join('\n')}`,
  })
  return { results, pullRequest: created }
}

async function main() {
  const eventPath = process.env.GITHUB_EVENT_PATH
  const event = eventPath ? JSON.parse(await fs.readFile(eventPath, 'utf8')) : undefined
  const repository = process.env.GITHUB_REPOSITORY ?? event?.repository?.full_name
  const token = process.env.GITHUB_TOKEN
  if (!repository || !token) {
    throw new Error('GITHUB_REPOSITORY and GITHUB_TOKEN are required')
  }
  const client = createGitHubClient({ token, repository })
  if (process.env.GITHUB_EVENT_NAME === 'workflow_dispatch') {
    const numbers = (process.env.PR_NUMBERS ?? '').split(',').map(value => Number(value.trim())).filter(value => Number.isInteger(value) && value > 0)
    if (!numbers.length) {
      throw new Error('PR_NUMBERS must contain at least one PR number')
    }
    console.log(JSON.stringify(await backfillPullRequests(client, numbers, { runId: process.env.GITHUB_RUN_ID })))
    return
  }
  console.log(JSON.stringify(await processWorkflowRun(client, event?.workflow_run)))
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error(error.stack ?? error)
    process.exitCode = 1
  })
}
