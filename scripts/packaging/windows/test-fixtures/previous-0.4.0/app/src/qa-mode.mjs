// Explicit loopback-only QA connector configuration. Normal customer launches
// never have RUME_REQUIRE_FIXTURE, so this module does not alter production.
// The synthetic MCP implementation and authorization live outside the app.
import { readFileSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'

export const QA_MARKER_FILE = '.rume-qa'
export const QA_MARKER = 'synthetic'
export const QA_ORIGIN_FILE = 'agent-mail-origin'

function inside(root, candidate) {
  const rel = relative(resolve(root), resolve(candidate))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

export function resolveQaConnector(env = {}, { home = '', profile = '' } = {}) {
  if (env.RUME_REQUIRE_FIXTURE !== '1') return null
  const qaDir = typeof env.HABIFF_RUME_QA === 'string' ? env.HABIFF_RUME_QA.trim() : ''
  if (!qaDir || !home || !profile) throw new Error('Synthetic connector requires the isolated QA boundary.')
  const root = resolve(qaDir)
  if (!inside(root, home) || !inside(root, profile) || resolve(home) !== resolve(profile, 'data')) {
    throw new Error('Synthetic connector requires the isolated QA home.')
  }
  try {
    if (readFileSync(join(root, QA_MARKER_FILE), 'utf8').trim() !== QA_MARKER) throw new Error('bad marker')
  } catch {
    throw new Error('Synthetic connector requires the local QA marker.')
  }
  let origin
  try {
    origin = new URL(readFileSync(join(root, QA_ORIGIN_FILE), 'utf8').trim())
  } catch {
    throw new Error('Synthetic connector origin is not configured.')
  }
  if (
    origin.protocol !== 'http:' ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname) ||
    !/^\/mcp\/?$/.test(origin.pathname) ||
    origin.username || origin.password || origin.search || origin.hash
  ) {
    throw new Error('Synthetic connector origin must be a loopback /mcp URL.')
  }
  return { syntheticOrigin: origin.href }
}
