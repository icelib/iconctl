// npm 11 returns an array. npm 12 keys each record by package name.
export function packedFilename(stdout: string, expected: { name: string, version: string }) {
  const result: unknown = JSON.parse(stdout)
  if (result && typeof result === 'object' && Object.keys(result).length === 1) {
    const record: unknown = Array.isArray(result) ? result[0] : (result as Record<string, unknown>)[expected.name]
    if (record && typeof record === 'object'
      && 'name' in record && record.name === expected.name
      && 'version' in record && record.version === expected.version
      && 'filename' in record && typeof record.filename === 'string'
      && /^[^/\\]+\.tgz$/u.test(record.filename)) {
      return record.filename
    }
  }
  throw new Error('npm pack did not return the expected package')
}
