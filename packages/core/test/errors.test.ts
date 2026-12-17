import type { SerializeIconctlErrorOptions, SyncIssue } from '../src/errors'
import { Buffer } from 'node:buffer'
import { formatIconctlError, formatSyncIssues, IconctlAbortError, IconctlError, IconctlSyncError, serializeIconctlError } from '../src/errors'

it('preserves the existing formatting for issues without collision groups', () => {
  const issues: SyncIssue[] = [
    { name: 'arrow', nodeId: '1:2', stage: 'download', message: 'SVG download failed' },
    { name: 'bell', stage: 'process', message: 'Invalid SVG' },
  ]
  const expected = '- arrow (1:2) [download]: SVG download failed\n- bell [process]: Invalid SVG'
  expect(formatSyncIssues(issues)).toBe(expected)
  expect(new IconctlSyncError(issues).message).toBe(`Icon sync failed:\n${expected}`)
  expect(formatSyncIssues([])).toBe('')
})

it('groups name collisions once and includes actionable details for every node', () => {
  const message = 'Duplicate icon name "bell" is shared by 2 Figma nodes.'
  const issues: SyncIssue[] = [{
    name: 'bell',
    stage: 'import',
    message,
    collisionGroup: 'bell',
    sourceIndex: 0,
    fileKey: 'design',
    nodeId: '34:1698',
    originalName: ' Bell ',
    normalizedName: 'bell',
    parentPath: ['Icons', 'Notifications'],
    proposedName: 'bell',
    figmaUrl: 'https://www.figma.com/design/design?node-id=34-1698',
  }, {
    name: 'arrow',
    stage: 'download',
    message: 'SVG download failed',
  }, {
    name: 'bell',
    stage: 'import',
    message,
    collisionGroup: 'bell',
    sourceIndex: 0,
    fileKey: 'design',
    nodeId: '5398:44',
    originalName: 'bell',
    normalizedName: 'bell',
    parentPath: ['Icons', 'Legacy'],
    proposedName: 'bell-5398-44',
    figmaUrl: 'https://www.figma.com/design/design?node-id=5398-44',
  }]
  const formatted = formatSyncIssues(issues)
  expect(formatted.split(message)).toHaveLength(2)
  expect(formatted).toBe([
    `- bell [import] (source 0, file design): ${message}`,
    '  - name: " Bell "; node: 34:1698; path: "Icons" > "Notifications"; normalized: "bell"; proposed: "bell"; URL: https://www.figma.com/design/design?node-id=34-1698',
    '  - name: "bell"; node: 5398:44; path: "Icons" > "Legacy"; normalized: "bell"; proposed: "bell-5398-44"; URL: https://www.figma.com/design/design?node-id=5398-44',
    '- arrow [download]: SVG download failed',
  ].join('\n'))
  expect(new IconctlSyncError(issues).message).toBe(`Icon sync failed:\n${formatted}`)
})

it('keeps collision groups from separate sources and files distinct without losing node messages', () => {
  const issue: SyncIssue = { name: 'bell', stage: 'import', message: 'Collision', collisionGroup: 'bell', sourceIndex: 0, fileKey: 'design' }
  const formatted = formatSyncIssues([
    issue,
    { ...issue, name: 'bell-alias', originalName: 'Bell', nodeId: '2:3', message: 'Assigned a stable name' },
    { ...issue, sourceIndex: 1 },
    { ...issue, fileKey: 'another-design' },
  ])
  expect(formatted.match(/^- bell \[import\]/gm)).toHaveLength(3)
  expect(formatted).toContain('name: "Bell"; node: 2:3; icon: "bell-alias"; Assigned a stable name')
  expect(formatted).toContain('(source 1, file design)')
  expect(formatted).toContain('(source 0, file another-design)')
})

it('keeps ErrorOptions compatibility and exposes optional diagnostic metadata', () => {
  const cause = new TypeError('connection reset')
  const error = new IconctlError('Figma failed', {
    cause,
    code: 'FIGMA_HTTP_ERROR',
    httpStatus: 429,
    retryable: true,
    retryAfterMs: 30000,
    sourceType: 'figma',
    sourceIndex: 1,
    operation: 'document',
  })
  expect(error).toMatchObject({ name: 'IconctlError', cause, code: 'FIGMA_HTTP_ERROR', httpStatus: 429, retryable: true, retryAfterMs: 30000, sourceType: 'figma', sourceIndex: 1, operation: 'document' })
  expect(serializeIconctlError(error)).toEqual({ name: 'IconctlError', message: 'Figma failed', code: 'FIGMA_HTTP_ERROR', httpStatus: 429, retryable: true, retryAfterMs: 30000, sourceType: 'figma', sourceIndex: 1, operation: 'document', cause: { name: 'TypeError', message: 'connection reset' } })
  expect(new IconctlError('legacy', { cause }).cause).toBe(cause)
  expect(new IconctlAbortError(cause)).toMatchObject({ name: 'AbortError', code: 'ABORT_ERR', cause })
  const enriched = new IconctlSyncError([], 'Source failed')
  enriched.sourceType ??= 'figma'
  enriched.sourceIndex ??= 2
  expect(enriched).toMatchObject({ name: 'IconctlSyncError', sourceType: 'figma', sourceIndex: 2 })
})

it('serializes only safe diagnostic fields in messages, causes, issues and aggregate errors', () => {
  const secret = 'private / value'
  const error = new IconctlSyncError([{
    name: 'arrow',
    message: 'SVG failed, access_token="issue-access-token"',
    stage: 'download',
    sourceType: 'figma',
    sourceIndex: 0,
    fileKey: 'design-file',
    nodeId: '1:2',
    code: 'FIGMA_HTTP_ERROR',
    httpStatus: 429,
    retryable: true,
    retryAfterMs: 2000,
    operation: 'figma-svg',
    request: { headers: { authorization: 'never-copy-request' } },
  } as never], 'Failed', {
    code: 'ICON_SYNC_FAILED',
    sourceType: 'figma',
    cause: new AggregateError([
      new Error(`Connection failed: ${secret}; ${encodeURIComponent(secret)}`),
      new Error('https://url-user:url-password@api.example/v1/files?token=query-secret&signature=signed-secret&code=oauth-code&sig=azure-signature#code=fragment-oauth-code\nBearer dynamic-access-token\nBasic dXNlcjpwYXNz\nfigd_figma-pat\n{"refreshToken":"refresh-secret","client_secret":"client-secret"}'),
    ], 'Recovery failed'),
  })
  Object.assign(error, { headers: { authorization: 'never-copy-header' }, response: { data: 'never-copy-response' }, stack: 'never-copy-stack' })
  const safe = serializeIconctlError(error, { secrets: [secret] })
  const json = JSON.stringify(safe)
  for (const hidden of [secret, encodeURIComponent(secret), 'issue-access-token', 'url-user', 'url-password', 'query-secret', 'signed-secret', 'oauth-code', 'azure-signature', 'fragment-oauth-code', 'dynamic-access-token', 'dXNlcjpwYXNz', 'figd_figma-pat', 'refresh-secret', 'client-secret', 'never-copy-request', 'never-copy-header', 'never-copy-response', 'never-copy-stack']) {
    expect(json).not.toContain(hidden)
  }
  expect(safe).toMatchObject({ code: 'ICON_SYNC_FAILED', issues: [{ name: 'arrow', stage: 'download', sourceType: 'figma', sourceIndex: 0, fileKey: 'design-file', nodeId: '1:2', code: 'FIGMA_HTTP_ERROR', httpStatus: 429, retryable: true, retryAfterMs: 2000, operation: 'figma-svg' }], cause: { name: 'AggregateError', message: 'Recovery failed', errors: [{ name: 'Error', message: expect.stringContaining('Connection failed') }, { message: expect.stringContaining('api.example/v1/files') }] } })
  expect(safe.issues?.[0]).not.toHaveProperty('request')
})

it('removes local filesystem paths from public diagnostics while retaining HTTP URLs', () => {
  const paths = ['/Users/person/private credentials.json', '/tmp/private/icons.ts', '/home/service/icons.svg', 'C:\\Users\\person\\credentials.json', '\\\\server\\private\\credentials.json']
  const error = new IconctlError(`ENOENT open '${paths[0]}'\nCannot import '${paths[1]}'\nRead ${paths[2]}\nOpen "${paths[3]}"\nRead ${paths[4]}\nFetch https://api.figma.com/v1/files/design-file`, {
    cause: new Error('Cannot import file:///private/credentials.json'),
  })
  const safe = serializeIconctlError(error)
  const json = JSON.stringify(safe)
  for (const path of paths) {
    expect(json).not.toContain(path)
    expect(safe.message).not.toContain(path)
  }
  expect(safe.cause?.message).toBe('Cannot import [path]')
  expect(safe.message).toContain('https://api.figma.com/v1/files/design-file')
  expect(safe.message).toContain('ENOENT open')
})

it('serializes collision details and redacts sensitive values in every new string field', () => {
  const secret = 'private-design-name'
  const safe = serializeIconctlError({
    message: 'Name collision',
    issues: [{
      name: 'bell',
      message: 'Assigned a stable name',
      stage: 'import',
      severity: 'warning',
      originalName: `Bell ${secret}`,
      normalizedName: `bell-${secret}`,
      parentPath: ['Icons', secret, 'figd_private-token'],
      proposedName: `bell-${secret}-1-2`,
      figmaUrl: `https://www.figma.com/design/file?node-id=1-2&token=${secret}`,
      collisionGroup: `group-${secret}`,
    }, {
      name: 'other',
      message: 'Error',
      stage: 'import',
      severity: 'error',
    }, {
      name: 'invalid',
      message: 'Error',
      stage: 'import',
      severity: 'fatal',
    }],
  }, { secrets: [secret] })
  expect(JSON.stringify(safe)).not.toContain(secret)
  expect(safe.issues?.[0]).toEqual({
    name: 'bell',
    message: 'Assigned a stable name',
    stage: 'import',
    severity: 'warning',
    originalName: 'Bell [redacted]',
    normalizedName: 'bell-[redacted]',
    parentPath: ['Icons', '[redacted]', '[redacted]'],
    proposedName: 'bell-[redacted]-1-2',
    figmaUrl: 'https://www.figma.com/design/file?node-id=1-2&token=[redacted]',
    collisionGroup: 'group-[redacted]',
  })
  expect(safe.issues?.[1]?.severity).toBe('error')
  expect(safe.issues?.[2]).not.toHaveProperty('severity')
})

it('bounds collision paths and shares the existing diagnostic character budget', () => {
  const safe = serializeIconctlError({
    message: 'Name collision',
    issues: Array.from({ length: 5 }, () => ({
      name: 'bell',
      message: 'Collision',
      stage: 'import',
      parentPath: Array.from({ length: 100 }, () => 'x'.repeat(1000)),
      figmaUrl: `https://www.figma.com/design/${'x'.repeat(5000)}`,
    })),
  })
  expect(safe.issues?.[0]?.parentPath).toHaveLength(20)
  expect(safe.issues?.[0]?.parentPath?.every(segment => segment.length <= 256)).toBe(true)
  expect(safe.issues?.[0]?.figmaUrl?.length).toBeLessThanOrEqual(2000)
  expect(safe.truncated).toBe(true)
  expect(JSON.stringify(safe).length).toBeLessThan(18000)
})

it('does not invoke getters in collision metadata or parent path array entries', () => {
  const getter = vi.fn(() => {
    throw new Error('do not invoke')
  })
  const fields = ['severity', 'originalName', 'normalizedName', 'proposedName', 'figmaUrl', 'collisionGroup']
  const parentPath = ['Icons', 'unsafe']
  Object.defineProperty(parentPath, '1', { get: getter })
  const issue = Object.defineProperties({ name: 'bell', message: 'Collision', stage: 'import', parentPath }, Object.fromEntries(fields.map(field => [field, { get: getter }])))
  const safe = serializeIconctlError({ message: 'Name collision', issues: [issue] })
  expect(safe.issues?.[0]).toEqual({ name: 'bell', message: 'Collision', stage: 'import', parentPath: ['Icons'] })
  expect(getter).not.toHaveBeenCalled()
  Object.defineProperty(issue, 'parentPath', { get: getter })
  expect(serializeIconctlError({ message: 'Name collision', issues: [issue] }).issues?.[0]).not.toHaveProperty('parentPath')
  expect(getter).not.toHaveBeenCalled()
})

it('bounds long and deeply nested diagnostics and reports truncation', () => {
  let error = new IconctlError('deep')
  for (let index = 0; index < 20; index++) {
    error = new IconctlError(`depth ${index}`, { cause: error })
  }
  expect(JSON.stringify(serializeIconctlError(error))).toContain('Error details truncated')
  const issues = Array.from({ length: 100 }, (_, index) => ({ name: `icon-${index}`, message: 'x'.repeat(10000), stage: 'process' as const }))
  const safe = serializeIconctlError(new IconctlSyncError(issues))
  expect(safe.message.length).toBeLessThanOrEqual(4000)
  expect(safe.issues).toHaveLength(50)
  expect(safe.truncated).toBe(true)
  expect(JSON.stringify(safe).length).toBeLessThan(22000)
  const aggregated = serializeIconctlError(new AggregateError(Array.from({ length: 20 }, () => new Error('nested')), 'many failures'))
  expect(aggregated.errors).toHaveLength(10)
  expect(aggregated.truncated).toBe(true)
})

it('handles cycles, unknown thrown values and hostile properties without invoking getters', () => {
  const cyclic = new IconctlError('cyclic')
  cyclic.cause = cyclic
  expect(serializeIconctlError(cyclic).cause).toEqual({ name: 'Error', message: '[Circular error cause]', truncated: true })
  expect(serializeIconctlError('plain failure')).toEqual({ name: 'Error', message: 'plain failure' })
  expect(serializeIconctlError(undefined)).toEqual({ name: 'Error', message: 'Unknown error' })
  const getter = vi.fn(() => {
    throw new Error('do not invoke')
  })
  const hostile = Object.defineProperties({}, { message: { get: getter }, cause: { get: getter }, stack: { get: getter } })
  expect(() => serializeIconctlError(hostile)).not.toThrow()
  expect(getter).not.toHaveBeenCalled()
  const proxy = Proxy.revocable([], {})
  proxy.revoke()
  expect(() => serializeIconctlError({ message: 'safe root', issues: proxy.proxy })).not.toThrow()
  expect(serializeIconctlError(new Error('\u001B[31mred error\u001B[39m\n    at privateStackFrame (file.js:1:1)')).message).toBe('red error')
})

it('uses explicitly injected environment secrets without scanning ambient environment', () => {
  vi.stubEnv('HOST_PRIVATE_TOKEN', 'ambient-value-keep')
  try {
    const env = {
      HOST_TOKEN: 'token-a/with space',
      CLIENT_SECRET: 'secret-b+extra',
      PASSWORD: 'password-c',
      APIKEY: 'api-d',
      API_KEY: 'api-e',
      ACCESSKEY: 'access-f',
      ACCESS_KEY: 'access-g',
      CREDENTIAL: 'credential-h',
      NOT_SENSITIVE: 'visible-value',
      EMPTY_TOKEN: '',
      UNSET_TOKEN: undefined,
    }
    const credentials = Object.entries(env).filter(([key, value]) => key !== 'NOT_SENSITIVE' && value).map(([, value]) => value!)
    const variants = credentials.flatMap(value => [value, encodeURIComponent(value), encodeURIComponent(encodeURIComponent(value)), Buffer.from(value).toString('base64'), new URLSearchParams({ value }).toString().slice(6).replace(/%[\dA-F]{2}/g, match => match.toLowerCase())])
    const error = new Error([...variants, env.NOT_SENSITIVE, 'ambient-value-keep'].join(' | '))
    expect(serializeIconctlError(new Error('ambient-value-keep')).message).toBe('ambient-value-keep')
    const safe = serializeIconctlError(error, { env })
    for (const variant of variants) {
      expect(safe.message).not.toContain(variant)
    }
    expect(safe.message).toContain('visible-value')
    expect(safe.message).toContain('ambient-value-keep')
  }
  finally {
    vi.unstubAllEnvs()
  }
})

it('applies host patterns globally without touching regex state or invoking overrides', () => {
  const getter = vi.fn(() => {
    throw new Error('do not invoke')
  })
  const pattern = /giga_key_[\w-]+/iy
  pattern.lastIndex = 7
  for (const key of ['source', 'flags', 'global', 'ignoreCase', 'sticky', 'exec']) {
    Object.defineProperty(pattern, key, { get: getter })
  }
  const error = new Error('Request GIGA_KEY_one and giga_key_two failed')
  expect(serializeIconctlError(error).message).toContain('giga_key_two')
  expect(serializeIconctlError(error, { redactions: [pattern] }).message).toBe('Request [redacted] and [redacted] failed')
  expect(pattern.lastIndex).toBe(7)
  expect(getter).not.toHaveBeenCalled()
  expect(serializeIconctlError(new Error('line-one\nline-two'), { redactions: [/^line-.+$/m] }).message).toBe('[redacted]\n[redacted]')
})

it('redacts encoded query keys, fragments, credentials and nested signed URLs', () => {
  const message = [
    'https://cdn.example/a?%74oken=encoded-one&%2574oken=encoded-two&ok=visible',
    'https://cdn.example/a#access_key=fragment-three',
    'https://cdn.example/a?%74oken=bad%zz-malformed-value',
    'https://host.example/?next=https%3A%2F%2Fcdn.example%2Fa%3FX-Amz-Signature%3Dnested-four',
    'https://user-five:pass-six@api.example/a',
    'https://host.example/?next=https%3A%2F%2Fencoded-user%3Aencoded-pass%40api.example%2Fa',
    'Basic base64-seven Bearer bearer-eight',
  ].join('\n')
  const safe = serializeIconctlError(new Error(message))
  for (const hidden of ['encoded-one', 'encoded-two', 'fragment-three', 'malformed-value', 'nested-four', 'user-five', 'pass-six', 'encoded-user', 'encoded-pass', 'base64-seven', 'bearer-eight']) {
    expect(safe.message).not.toContain(hidden)
  }
  expect(safe.message).toContain('ok=visible')
  expect(safe.message).toContain('https://cdn.example/a')
})

it('cleans controls and sanitizes every nested diagnostic while retaining retry metadata', () => {
  const secret = 'private-nested-value'
  const error = new IconctlSyncError([{
    name: 'home',
    stage: 'download',
    message: `\u001B[31m${secret}\u001B[0m`,
    code: 'FIGMA_HTTP_ERROR',
    httpStatus: 429,
    retryAfterMs: 1000,
    retryable: true,
    sourceIndex: 2,
  }], 'Failed\r\nNext\u0000\u202E line', {
    code: 'SYNC_FAILED',
    httpStatus: 502,
    sourceType: 'figma',
    operation: 'download',
    cause: new AggregateError([new Error(`Read '/Users/private/credentials.json' ${secret}\n    at privateFrame (private.js:1:1)`)], 'Nested\u0007 failure'),
  })
  const safe = serializeIconctlError(error, { env: { PRIVATE_TOKEN: secret } })
  const text = JSON.stringify(safe)
  for (const hidden of [secret, 'Users/private', 'privateFrame', '\\u0000', '\\u202e', '\\u001b', '\\u0007']) {
    expect(text).not.toContain(hidden)
  }
  expect(safe.message).toContain('Failed\nNext line')
  expect(safe).toMatchObject({ code: 'SYNC_FAILED', httpStatus: 502, sourceType: 'figma', operation: 'download', issues: [{ httpStatus: 429, retryAfterMs: 1000, retryable: true, sourceIndex: 2 }] })
  expect(safe.cause?.errors?.[0]?.message).toBe('Read \'[path]\' [redacted]')
})

it('handles overlapping short secrets in a single pass and protects known secrets before custom rules', () => {
  const safe = serializeIconctlError(new Error('abcd abc a'), { secrets: ['a', 'abc', 'abcd', '[', 'redacted'] })
  expect(safe.message).toBe('[redacted] [redacted] [redacted]')
  expect(serializeIconctlError(new Error('abc-very-private-end'), { secrets: ['abc-very-private-end'], redactions: [/abc/g] }).message).toBe('[redacted]')
  expect(serializeIconctlError(new Error('abcd'), { secrets: ['abc', 'bcd'] }).message).toBe('[redacted]')
  const escaped = 'special.*+?^${}()|[]\\ value'
  expect(serializeIconctlError(new Error(escaped), { secrets: [escaped] }).message).toBe('[redacted]')
  const controls = 'before\u0000after'
  expect(serializeIconctlError(new Error(controls), { secrets: [controls] }).message).toBe('[redacted]')
})

it('fails closed for oversized or invalid custom redaction configuration and huge text', () => {
  const error = new Error('do-not-expose')
  const configurations: SerializeIconctlErrorOptions[] = [
    { secrets: Array.from<string>({ length: 257 }).fill('known') },
    { secrets: ['x'.repeat(64_001)] },
    { env: Object.fromEntries(Array.from({ length: 2049 }, (_, index) => [`KEY_${index}`, 'value'])) },
    { redactions: Array.from<RegExp>({ length: 33 }).fill(/known/) },
    { redactions: [new RegExp('x'.repeat(4097))] },
    { redactions: [{} as RegExp] },
  ]
  for (const options of configurations) {
    expect(serializeIconctlError(error, options).message).toBe('[Error text omitted]')
  }
  const longSecret = 'x'.repeat(65_000)
  expect(serializeIconctlError(new Error(longSecret)).message).toBe('[Oversized error text omitted]')
  const expanded = serializeIconctlError(new Error('x'.repeat(8000)), { redactions: [/x/, /./] })
  expect(expanded.message).toBe('[Oversized error text omitted]')
})

it('ignores getters in host options and handles revoked proxies', () => {
  const getter = vi.fn(() => {
    throw new Error('do not invoke')
  })
  const env = Object.defineProperty({}, 'HOST_TOKEN', { enumerable: true, get: getter })
  const options = Object.defineProperty({ env }, 'redactions', { get: getter })
  expect(serializeIconctlError(new Error('visible'), options).message).toBe('visible')
  const revoked = Proxy.revocable({}, {})
  revoked.revoke()
  expect(serializeIconctlError(revoked.proxy).message).toBe('Unknown error')
  expect(serializeIconctlError(new Error('hidden'), { env: revoked.proxy }).message).toBe('[Error text omitted]')
  expect(getter).not.toHaveBeenCalled()
})

it('formats sanitized messages, codes, HTTP statuses, issues, causes and aggregate children', () => {
  const error = new IconctlError('Task failed', { code: 'SYNC_FAILED', httpStatus: 502, cause: new AggregateError([new Error('giga_key_secret')], 'Provider failed') })
  Object.assign(error, { issues: [{ name: 'home', stage: 'download', message: 'Retry later' }] })
  expect(formatIconctlError(error, { redactions: [/giga_key_\w+/] })).toBe([
    'Task failed [SYNC_FAILED, HTTP 502]',
    '- home [download] Retry later',
    'Caused by Provider failed',
    'Caused by - [redacted]',
  ].join('\n'))
  expect(formatIconctlError(new Error('simple'))).toBe('simple')
  expect(formatIconctlError({ message: '', name: 'CustomError' })).toBe('CustomError')
  const huge = new AggregateError(Array.from({ length: 10 }, () => new Error('x'.repeat(4000))), 'many')
  expect(formatIconctlError(huge).length).toBeLessThanOrEqual(8000)
  expect(formatIconctlError(huge)).toContain('[truncated]')
})

it('counts unique secrets once when enforcing the configuration character budget', () => {
  const secret = 'x'.repeat(33_000)
  const options = { secrets: [secret, secret], env: { SAME_TOKEN: secret } }
  expect(serializeIconctlError(new Error('visible'), options).message).toBe('visible')
  expect(serializeIconctlError(new Error(secret), options).message).toBe('[redacted]')
})
