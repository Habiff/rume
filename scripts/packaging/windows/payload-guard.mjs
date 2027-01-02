import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

export const QA_MARKER = 'Synthetic QA fixture marker — do not ship'
export const SYNTHETIC_CREDENTIAL = 'synthetic-token'
const TEXT = /\.(mjs|js|json|html|css|md|txt|cmd)$/i
const FIXTURE_PATH = /(^|[/\\])[^/\\]*fixture[^/\\]*([/\\]|$)/i

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? walk(path) : [path]
  })
}

export function assertCustomerPayload(stage) {
  const files = walk(stage)
  if (!files.length) throw new Error('customer payload is empty')
  for (const file of files) {
    const rel = relative(stage, file).replaceAll('\\', '/')
    if (FIXTURE_PATH.test(rel)) throw new Error(`QA fixture leaked into staged app: ${rel}`)
    if (!TEXT.test(rel)) continue
    const text = readFileSync(file, 'utf8')
    if (text.includes(QA_MARKER)) throw new Error(`QA fixture leaked into staged app: ${rel}`)
    if (text.includes(SYNTHETIC_CREDENTIAL)) throw new Error(`synthetic credential leaked into staged app: ${rel}`)
  }
  return files.length
}
