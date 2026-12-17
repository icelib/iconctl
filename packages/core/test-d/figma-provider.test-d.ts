import type { FigmaAuth, FigmaAuthInspection, FigmaAuthProvider, FigmaCredentialStore, SyncOptions } from '..'
import { expectError, expectType } from 'tsd'
import { createFigmaAuthProvider, createFileFigmaCredentialStore, preflightFigmaNaming, resolveConfig } from '..'

const store: FigmaCredentialStore = createFileFigmaCredentialStore({ directory: '/private/figma-oauth' })
const provider: FigmaAuthProvider = createFigmaAuthProvider({ store, env: {}, oauthTimeoutMs: 1000 })
expectType<Promise<FigmaAuth>>(provider())
expectType<Promise<FigmaAuthInspection>>(provider.inspect())
expectType<Promise<FigmaAuthInspection>>(provider.refresh({ signal: new AbortController().signal }))
const config = resolveConfig({ prefix: 'icons', sources: [] })
const options: SyncOptions = { config, figmaAuthProvider: provider }
void options
void preflightFigmaNaming({ config, figmaAuthProvider: provider })
expectError(createFigmaAuthProvider({ env: {} }))
expectError(createFileFigmaCredentialStore({ directory: 1 }))
