// Canonical install paths and private-preview pointer validation.
// Windows identity is case-insensitive and may be reached through an 8.3
// alias, so compare real paths when the OS can resolve them.
import { realpathSync } from 'node:fs'
import { posix, win32 } from 'node:path'

const GUID_N = /^[0-9a-f]{32}$/i

function pathApi(platform) {
  return platform === 'win32' ? win32 : posix
}

function stripWindowsNamespace(path) {
  if (path.startsWith('\\\\?\\UNC\\')) return `\\\\${path.slice(8)}`
  if (path.startsWith('\\\\?\\')) return path.slice(4)
  return path
}

// Resolve the real path when it exists. A new preview target does not exist
// until the installer extracts it, so a lexical fallback is expected there.
function resolveIdentity(value, api, platform, realpath) {
  const absolute = api.resolve(value)
  try {
    const resolved = platform === 'win32' ? stripWindowsNamespace(realpath(absolute)) : realpath(absolute)
    const canonical = api.resolve(resolved)
    return { path: platform === 'win32' ? canonical.toLowerCase() : canonical, resolved: true }
  } catch {
    return { path: platform === 'win32' ? absolute.toLowerCase() : absolute, resolved: false }
  }
}

export function canonicalPathIdentity(value, { platform = process.platform, realpath = realpathSync.native } = {}) {
  const raw = String(value || '').trim()
  if (!raw) throw new Error('Path identity required')
  const api = pathApi(platform)
  const input = platform === 'win32' ? stripWindowsNamespace(raw) : raw
  if (!api.isAbsolute(input)) throw new Error('Absolute path required')
  const absolute = api.resolve(input)
  let canonical = absolute
  try {
    canonical = realpath(absolute)
  } catch {
    // The target may not exist yet; a lexical absolute path is the fallback.
  }
  if (platform === 'win32') canonical = stripWindowsNamespace(canonical)
  canonical = api.resolve(canonical)
  return platform === 'win32' ? canonical.toLowerCase() : canonical
}

export function samePathIdentity(a, b, options) {
  try {
    return canonicalPathIdentity(a, options) === canonicalPathIdentity(b, options)
  } catch {
    return false
  }
}

export function validatePreviewActivation({ next, oldDir, channelRoot, platform = process.platform, realpath = realpathSync.native } = {}) {
  const target = String(next || '').trim()
  if (!target) throw new Error('Invalid preview activation')
  const api = pathApi(platform)
  const rootIdentity = resolveIdentity(channelRoot, api, platform, realpath)
  const root = canonicalPathIdentity(channelRoot, { platform, realpath })
  const targetParent = resolveIdentity(api.dirname(target), api, platform, realpath)
  if (targetParent.path !== root) throw new Error('Invalid preview activation')
  const name = api.basename(target)
  if (!GUID_N.test(name)) throw new Error('Invalid preview activation')

  // A target directory may not exist before extraction. Its canonical parent
  // is the security boundary in that case: it must be a direct child of the
  // canonical channel root. If it does exist (including a junction), its own
  // real path must also remain a direct child of that root.
  const targetReal = resolveIdentity(target, api, platform, realpath)
  const canonicalName = api.basename(targetReal.path)
  if (!GUID_N.test(canonicalName)) throw new Error('Invalid preview activation')
  if (targetReal.resolved) {
    if (resolveIdentity(api.dirname(targetReal.path), api, platform, realpath).path !== root) {
      throw new Error('Invalid preview activation')
    }
    const relative = api.relative(rootIdentity.path, targetReal.path)
    if (!relative || relative === '..' || relative.startsWith(`..${api.sep}`) || api.isAbsolute(relative) || relative.includes(api.sep)) {
      throw new Error('Invalid preview activation')
    }
  }
  if (oldDir) {
    const oldIdentity = canonicalPathIdentity(oldDir, { platform, realpath })
    if (targetReal.path === oldIdentity) throw new Error('Invalid preview activation')
  }
  return target
}
