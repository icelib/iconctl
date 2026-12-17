import type { IconBundle, IconBundleComparison, SyncResult } from '..'
import { expectError, expectType } from 'tsd'
import { compareIconBundles, createIconBundle, hashIconBundle, validateIconBundle } from '..'

declare const result: SyncResult
const bundle = createIconBundle(result)
expectType<IconBundle>(bundle)
expectType<string>(hashIconBundle(bundle, { mode: 'strict' }))
expectType<IconBundleComparison>(compareIconBundles(undefined, bundle))
declare const value: unknown
validateIconBundle(value)
expectType<IconBundle>(value)
expectError(hashIconBundle(bundle, { mode: 'giga' }))
expectError(createIconBundle({ json: result.json }))
