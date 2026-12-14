import { expect, it } from 'vitest'
import { packedFilename } from '../src/npm-pack'

const expected = { name: '@example/icons', version: '1.2.3' }
const entry = { ...expected, filename: 'example-icons-1.2.3.tgz' }

it('reads the single confirmed package from npm 11 and 12', () => {
  for (const result of [[entry], { [expected.name]: entry }]) {
    expect(packedFilename(JSON.stringify(result), expected)).toBe(entry.filename)
  }
})

it('rejects empty, ambiguous, mismatched or invalid npm pack results', () => {
  for (const result of [null, [], {}, [entry, entry], { other: entry }, [{ ...entry, name: 'other' }], [{ ...entry, version: '1.2.2' }], [{ ...entry, filename: '../other.tgz' }], [expected]]) {
    expect(() => packedFilename(JSON.stringify(result), expected)).toThrow('expected package')
  }
})
