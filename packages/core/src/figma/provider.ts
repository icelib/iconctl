import type { FigmaAuthOptions } from '../request-options'
import type { ResolvedFigmaSourceConfig } from '../sources/types'
import type { FigmaAuth } from './auth'
import type { FigmaAuthInspection } from './inspect-auth'
import type { FigmaCredentials } from './oauth'
import { createHash, randomUUID } from 'node:crypto'
import { isAbsolute, join, resolve } from 'node:path'
import process from 'node:process'
import { IconctlError, serializeIconctlError } from '../errors'
import { resolveRequestOptions, waitForRequest, withRequestDeadline } from '../request-options'
import { environmentCredentials, resolveFigmaAuth, sharedCredentials, sharedRefresh } from './auth'
import { readFigmaCredentials, withFigmaCredentialsLock, writeFigmaCredentials } from './credentials'
import { inspectFigmaAuth } from './inspect-auth'

/** Adapters must isolate identities and make update exclusive, atomic and durable. */
export interface FigmaCredentialStore {
  read: (identity: string) => Promise<FigmaCredentials | undefined>
  /** Hold cross-process exclusivity through callback completion and persistence. */
  update: (identity: string, action: (current: FigmaCredentials | undefined) => Promise<FigmaCredentials>) => Promise<FigmaCredentials>
}

export interface FileFigmaCredentialStoreOptions {
  /** Absolute private directory. Each identity uses a version-1 <identity>.json file. */
  directory: string
}

const storeScopes = new WeakMap<FigmaCredentialStore, string>()

export function createFileFigmaCredentialStore(options: FileFigmaCredentialStoreOptions): FigmaCredentialStore {
  if (!isAbsolute(options.directory)) {
    throw new IconctlError('Figma credential storage directory must be absolute.')
  }
  const directory = resolve(options.directory)
  const file = (key: string) => {
    if (!/^[a-f0-9]{64}$/.test(key)) {
      throw new IconctlError('Invalid Figma credential identity.')
    }
    return join(directory, `${key}.json`)
  }
  const store: FigmaCredentialStore = {
    read: key => readFigmaCredentials(file(key)),
    update: (key, action) => withFigmaCredentialsLock(file(key), async (assertOwned) => {
      const updated = await action(await readFigmaCredentials(file(key)))
      await writeFigmaCredentials(file(key), updated, assertOwned)
      return updated
    }),
  }
  storeScopes.set(store, `persistent-file:${directory}`)
  return store
}

export interface CreateFigmaAuthProviderOptions extends FigmaAuthOptions {
  store: FigmaCredentialStore
  /** Captured at construction. Defaults to a copy of process.env. */
  env?: NodeJS.Dict<string>
  token?: string
}

export interface FigmaAuthProvider {
  (source?: Pick<ResolvedFigmaSourceConfig, 'token'>, sourceIndex?: number, options?: FigmaAuthOptions): Promise<FigmaAuth>
  /** Local reads only. Never bootstraps, refreshes or verifies credentials. */
  inspect: (options?: FigmaAuthOptions) => Promise<FigmaAuthInspection>
  /** Force refresh of the selected OAuth source. Returns secret-free local status. */
  refresh: (options?: FigmaAuthOptions) => Promise<FigmaAuthInspection>
}

function validateStored(value: FigmaCredentials | undefined, clientId: string, clientSecret: string): void {
  if (value && (value.clientId !== clientId || value.clientSecret !== clientSecret
    || ![value.accessToken, value.refreshToken].every(item => typeof item === 'string' && item.trim())
    || !Number.isFinite(value.expiresAt) || value.expiresAt <= 0)) {
    throw new IconctlError('Invalid stored Figma credentials.', { code: 'INVALID_FIGMA_CREDENTIALS' })
  }
}

/** Opt in to durable environment OAuth without changing default authentication. */
export function createFigmaAuthProvider(options: CreateFigmaAuthProviderOptions): FigmaAuthProvider {
  resolveRequestOptions(options)
  const env = { ...(options.env ?? process.env) }
  const store = options.store
  let scope = storeScopes.get(store)
  if (!scope) {
    scope = `persistent-adapter:${randomUUID()}`
    storeScopes.set(store, scope)
  }
  const policy = (overrides: FigmaAuthOptions = {}) => ({ ...options, ...overrides })
  const selected = (token?: string) => !(token?.trim() || options.token?.trim() || env['FIGMA_TOKEN']?.trim())
  const read = async (key: string) => {
    try {
      return await store.read(key)
    }
    catch {
      throw new IconctlError('Cannot read stored Figma credentials.', { code: 'FIGMA_CREDENTIAL_STORE_ERROR' })
    }
  }
  const bootstrap = () => {
    const supplied = environmentCredentials(env)
    if (!supplied) {
      return undefined
    }
    const key = createHash('sha256').update(JSON.stringify([supplied.clientId, supplied.clientSecret, supplied.refreshToken])).digest('hex')
    return { supplied, key }
  }
  const managedToken = async (rejected: string | undefined, force: boolean, overrides?: FigmaAuthOptions) => {
    const currentPolicy = policy(overrides)
    const resolved = resolveRequestOptions(currentPolicy)
    return withRequestDeadline({ signal: currentPolicy.signal, timeoutMs: resolved.oauthTimeoutMs, label: 'Figma OAuth', operation: 'figma-oauth-refresh' }, async (waiterSignal) => {
      const { supplied, key } = bootstrap()!
      const initial = await waitForRequest(() => read(key), waiterSignal)
      validateStored(initial, supplied.clientId, supplied.clientSecret)
      if (!force && initial && initial.expiresAt > Date.now() + 5 * 60_000 && initial.accessToken !== rejected) {
        return initial.accessToken
      }
      const updated = await waitForRequest(() => sharedRefresh(`${scope}:${key}`, resolved.oauthTimeoutMs, async (signal) => {
        let refreshError: unknown
        try {
          return await store.update(key, async (latest) => {
            try {
              validateStored(latest, supplied.clientId, supplied.clientSecret)
              if (signal.aborted) {
                throw signal.reason
              }
              // A sibling process may already have rotated since our initial read.
              if (latest && latest.accessToken !== rejected && latest.expiresAt > Date.now() + 5 * 60_000
                && (!force || latest.accessToken !== initial?.accessToken)) {
                return latest
              }
              return await sharedCredentials(latest ?? supplied, signal)
            }
            catch (error) {
              refreshError = error
              throw error
            }
          })
        }
        catch (error) {
          if (error === refreshError) {
            throw error
          }
          throw new IconctlError('Cannot update stored Figma credentials.', { code: 'FIGMA_CREDENTIAL_STORE_ERROR' })
        }
      }), waiterSignal)
      validateStored(updated, supplied.clientId, supplied.clientSecret)
      return updated.accessToken
    })
  }
  const provider: FigmaAuthProvider = Object.assign(async (source?: Pick<ResolvedFigmaSourceConfig, 'token'>, _sourceIndex?: number, overrides?: FigmaAuthOptions): Promise<FigmaAuth> => {
    const currentPolicy = policy(overrides)
    await waitForRequest(async () => {}, currentPolicy.signal)
    if (!selected(source?.token) || !bootstrap()) {
      return resolveFigmaAuth(source?.token?.trim() || options.token, env, currentPolicy)
    }
    return {
      kind: 'oauth',
      cacheIdentity: bootstrap()!.key,
      token: rejected => managedToken(rejected, false, overrides),
    }
  }, {
    async inspect(overrides?: FigmaAuthOptions): Promise<FigmaAuthInspection> {
      const currentPolicy = policy(overrides)
      const result = await inspectFigmaAuth({ ...currentPolicy, env, ...(options.token === undefined ? {} : { token: options.token }) })
      if (result.source !== 'environment-oauth') {
        return result
      }
      const entry = result.sources.find(item => item.selected)!
      if (entry.validity === 'invalid') {
        return result
      }
      const { supplied, key } = bootstrap()!
      try {
        const stored = await waitForRequest(() => read(key), currentPolicy.signal)
        validateStored(stored, supplied.clientId, supplied.clientSecret)
        entry.expiresAt = stored?.expiresAt ?? null
        entry.validity = stored && stored.expiresAt <= Date.now() ? 'expired' : 'unknown'
      }
      catch (error) {
        await waitForRequest(async () => {}, currentPolicy.signal)
        entry.validity = 'invalid'
        entry.error = serializeIconctlError(error, { secrets: Object.values(supplied) })
      }
      return result
    },
    async refresh(overrides?: FigmaAuthOptions): Promise<FigmaAuthInspection> {
      if (selected() && bootstrap()) {
        await managedToken(undefined, true, overrides)
      }
      else {
        const before = await provider.inspect(overrides)
        const expired = before.sources.find(item => item.selected)?.expiresAt
        const auth = await provider(undefined, undefined, overrides)
        const token = await auth.token()
        if (auth.kind === 'oauth' && expired !== null && expired !== undefined && expired > Date.now() + 5 * 60_000) {
          await auth.token(token)
        }
      }
      return provider.inspect(overrides)
    },
  })
  return provider
}
