// External QA helper: canonicalize a preview pointer so the historical
// updater sees the same Windows identity for its launcher and current.txt.
// The genuine 0.4.0 app must not be modified.
import { readFileSync, realpathSync, writeFileSync } from 'node:fs'

function stripWindowsNamespace(path) {
  if (path.startsWith('\\\\?\\UNC\\')) return `\\\\${path.slice(8)}`
  if (path.startsWith('\\\\?\\')) return path.slice(4)
  return path
}

export function canonicalizePreviewPointer(pointer, { realpath = realpathSync.native } = {}) {
  const value = readFileSync(pointer, 'utf8').trim()
  if (!value) throw new Error('Preview pointer is empty')
  const canonical = stripWindowsNamespace(realpath(value))
  writeFileSync(pointer, canonical)
  return canonical
}
