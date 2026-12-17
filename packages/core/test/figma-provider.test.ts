import type { FigmaCredentials, FigmaCredentialStore } from '../src'
import { createHash } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFigmaAuthProvider, createFileFigmaCredentialStore } from '../src'

const env = { FIGMA_CLIENT_ID: ' client ', FIGMA_CLIENT_SECRET: ' private-secret ', FIGMA_REFRESH_TOKEN: ' original-refresh ' }
const key = createHash('sha256').update(JSON.stringify(['client', 'private-secret', 'original-refresh'])).digest('hex')
const fresh = { clientId: 'client', clientSecret: 'private-secret', accessToken: 'access', refreshToken: 'rotated-refresh', expiresAt: Date.now() + 3600_000 }
const directories: string[] = []
async function setup() {
  const directory = await mkdtemp(join(tmpdir(), 'iconctl-provider-'))
  directories.push(directory)
  const store = createFileFigmaCredentialStore({ directory: join(directory, 'credentials/figma-oauth') })
  const options = { store, env: { ...env, ICONCTL_FIGMA_CREDENTIALS_FILE: join(directory, 'unused-local.json') } }
  return { directory, store, options, provider: createFigmaAuthProvider(options) }
}
function response(access = 'access', refresh = 'rotated-refresh') {
  return Response.json({ access_token: access, refresh_token: refresh, token_type: 'bearer', expires_in: 3600 })
}

afterEach(async () => {
  vi.unstubAllGlobals()
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

it('inspects without bootstrapping, creating directories or refreshing', async () => {
  const { provider, directory } = await setup()
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  expect((await provider.inspect()).source).toBe('environment-oauth')
  expect(await readdir(directory)).toEqual([])
  expect(fetch).not.toHaveBeenCalled()
})

it('persists v1 rotation with compatible identity and resumes in a new provider', async () => {
  const { provider, store, options, directory } = await setup()
  const fetch = vi.fn(async () => response())
  vi.stubGlobal('fetch', fetch)
  expect(await (await provider()).token()).toBe('access')
  expect((await store.read(key))?.refreshToken).toBe('rotated-refresh')
  const file = join(directory, 'credentials/figma-oauth', `${key}.json`)
  expect(JSON.parse(await readFile(file, 'utf8')).version).toBe(1)
  expect((await stat(file)).mode & 0o777).toBe(0o600)
  expect(await (await createFigmaAuthProvider(options)()).token()).toBe('access')
  expect(fetch).toHaveBeenCalledTimes(1)
  const inspected = await provider.inspect()
  expect(inspected.sources.find(item => item.selected)?.expiresAt).toBeGreaterThan(Date.now())
  expect(JSON.stringify(inspected)).not.toMatch(/private-secret|original-refresh|rotated-refresh/)
})

it('keeps PAT precedence, rejects incomplete OAuth and isolates identities', async () => {
  const { provider, options, store } = await setup()
  expect(await (await provider({ token: 'pat' })).token()).toBe('pat')
  const partial = createFigmaAuthProvider({ ...options, env: { FIGMA_CLIENT_ID: 'partial' } })
  await expect(partial()).rejects.toThrow('Set FIGMA_CLIENT_ID')
  expect((await partial.inspect()).sources.find(item => item.selected)?.validity).toBe('invalid')
  vi.stubGlobal('fetch', vi.fn(async () => response()))
  await (await provider()).token()
  const other = createFigmaAuthProvider({ ...options, env: { ...env, FIGMA_CLIENT_ID: 'other' } })
  await (await other()).token()
  expect((await store.read(key))?.clientId).toBe('client')
  expect((await other()).cacheIdentity).not.toBe((await provider()).cacheIdentity)
})

it('deduplicates concurrent refresh across provider and file adapter instances', async () => {
  const { provider, options, directory } = await setup()
  const sibling = createFigmaAuthProvider({ ...options, store: createFileFigmaCredentialStore({ directory: join(directory, 'credentials/figma-oauth') }) })
  const fetch = vi.fn(async () => {
    await new Promise(resolve => setTimeout(resolve, 20))
    return response()
  })
  vi.stubGlobal('fetch', fetch)
  await Promise.all(Array.from({ length: 10 }, async (_, i) => (await (i % 2 ? provider : sibling)()).token()))
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('force refreshes and retries a rejected token using the persisted refresh token', async () => {
  const { provider, store } = await setup()
  await store.update(key, async () => fresh)
  const fetch = vi.fn(async (_url, init: RequestInit) => {
    expect(String(init.body)).toBe(fetch.mock.calls.length === 1 ? 'refresh_token=rotated-refresh' : 'refresh_token=second-refresh')
    return response('second', 'second-refresh')
  })
  vi.stubGlobal('fetch', fetch)
  await provider.refresh()
  expect((await store.read(key))?.accessToken).toBe('second')
  expect(fetch).toHaveBeenCalledTimes(1)
  await (await provider()).token('second')
  expect(fetch).toHaveBeenCalledTimes(2)
})

it('cancels only one waiter and persists after cancellation during successful rotation', async () => {
  const { provider, store } = await setup()
  const controller = new AbortController()
  let arrived!: () => void
  const ready = new Promise<void>((resolve) => {
    arrived = resolve
  })
  let finish!: () => void
  const gate = new Promise<void>((resolve) => {
    finish = resolve
  })
  vi.stubGlobal('fetch', vi.fn(async () => {
    arrived()
    await gate
    return response()
  }))
  const a = (await provider(undefined, undefined, { signal: controller.signal })).token()
  const rejected = expect(a).rejects.toMatchObject({ code: 'ABORT_ERR' })
  await ready
  const b = (await provider()).token()
  controller.abort('private reason')
  finish()
  await rejected
  expect(await b).toBe('access')
  expect((await store.read(key))?.refreshToken).toBe('rotated-refresh')
})

it('persists even when its only waiter cancels after the response', async () => {
  const { provider, store } = await setup()
  const controller = new AbortController()
  let saved!: () => void
  const persisted = new Promise<void>((resolve) => {
    saved = resolve
  })
  const adapter: FigmaCredentialStore = {
    read: store.read,
    update: async (identity, action) => {
      const value = await store.update(identity, async (current) => {
        const updated = await action(current)
        controller.abort()
        return updated
      })
      saved()
      return value
    },
  }
  vi.stubGlobal('fetch', vi.fn(async () => response()))
  const managed = createFigmaAuthProvider({ store: adapter, env })
  await expect((await managed(undefined, undefined, { signal: controller.signal })).token()).rejects.toMatchObject({ code: 'ABORT_ERR' })
  await persisted
  expect((await store.read(key))?.refreshToken).toBe('rotated-refresh')
  expect(provider).toBeTypeOf('function')
})

it('times out a short waiter while a later sibling extends the shared refresh', async () => {
  const { provider } = await setup()
  let started!: () => void
  const ready = new Promise<void>((resolve) => {
    started = resolve
  })
  vi.stubGlobal('fetch', vi.fn(async () => {
    started()
    await new Promise(resolve => setTimeout(resolve, 100))
    return response()
  }))
  const short = (await provider(undefined, undefined, { oauthTimeoutMs: 40 })).token()
  const rejected = expect(short).rejects.toMatchObject({ code: 'REQUEST_TIMEOUT' })
  await ready
  const long = (await provider(undefined, undefined, { oauthTimeoutMs: 1000 })).token()
  await rejected
  expect(await long).toBe('access')
})

it('retries after failure without leaking adapter errors or overwriting saved credentials', async () => {
  const { provider, store } = await setup()
  await store.update(key, async () => ({ ...fresh, expiresAt: 1 }))
  vi.stubGlobal('fetch', vi.fn(async () => new Response('private-secret', { status: 401 })))
  await expect(provider.refresh()).rejects.toMatchObject({ httpStatus: 401 })
  expect((await store.read(key))?.refreshToken).toBe('rotated-refresh')
  vi.stubGlobal('fetch', vi.fn(async () => response()))
  await provider.refresh()
  const adapter: FigmaCredentialStore = {
    read: async () => {
      throw new Error('private-secret')
    },
    update: async () => {
      throw new Error('private-secret')
    },
  }
  const broken = createFigmaAuthProvider({ store: adapter, env })
  expect(JSON.stringify(await broken.inspect())).not.toContain('private-secret')
  await expect((await broken()).token()).rejects.toThrow('Cannot read stored')
})

it('supports custom storage and rejects foreign credentials and unsafe file keys', async () => {
  let value: FigmaCredentials | undefined
  const store: FigmaCredentialStore = {
    read: async () => value,
    update: async (_, action) => {
      value = await action(value)
      return value
    },
  }
  const provider = createFigmaAuthProvider({ store, env })
  vi.stubGlobal('fetch', vi.fn(async () => response()))
  await provider.refresh()
  expect(value?.refreshToken).toBe('rotated-refresh')
  value = { ...fresh, clientId: 'foreign' }
  await expect((await provider()).token()).rejects.toThrow('Invalid stored')
  const setupResult = await setup()
  expect(() => setupResult.store.read('../outside')).toThrow('Invalid Figma credential identity')
  expect(() => createFileFigmaCredentialStore({ directory: 'relative' })).toThrow('absolute')
})
