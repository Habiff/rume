// Cross-platform process-exit proof for native migration transitions.
// The CLI stop contract waits for the HTTP listener to disappear, which can
// happen just before the old process finishes exiting. Starting a successor
// before the old process is gone can leave two owners of one profile.
import { setTimeout as delay } from 'node:timers/promises'

export function processIsAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM means the process exists but belongs to another security context.
    return error?.code === 'EPERM'
  }
}

/**
 * Wait until pid no longer exists. Returns true when gone, false on timeout.
 * Invalid pids are rejected rather than treated as success.
 */
export async function waitForProcessExit(pid, { timeoutMs = 10000, pollMs = 50 } = {}) {
  if (!Number.isInteger(pid) || pid <= 0) throw new Error(`invalid pid: ${pid}`)
  const deadline = Date.now() + timeoutMs
  while (processIsAlive(pid)) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) return false
    await delay(Math.min(pollMs, remaining))
  }
  return true
}
