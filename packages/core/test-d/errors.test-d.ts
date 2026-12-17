import type { SerializedIconctlError, SerializeIconctlErrorOptions } from '..'
import { expectError, expectType } from 'tsd'
import { formatIconctlError, serializeIconctlError } from '..'

const options: SerializeIconctlErrorOptions = {
  secrets: ['private'] as const,
  env: { HOST_TOKEN: 'token', MISSING: undefined } as const,
  redactions: [/host_key_[\w-]+/g] as const,
}
expectType<SerializedIconctlError>(serializeIconctlError(new Error('failure'), options))
expectType<string>(formatIconctlError(new Error('failure'), options))
expectType<string>(formatIconctlError(null))
expectError(serializeIconctlError(null, { env: { HOST_TOKEN: 123 } }))
expectError(formatIconctlError(null, { redactions: ['host_key'] }))
expectError(formatIconctlError(null, { secrets: [123] }))
