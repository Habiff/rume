// Bounded, redacted QA child output. Used only by external installed smoke.
import { spawn } from 'node:child_process'

export function redactQaText(value, secrets = []) {
  let text = String(value || '')
  for (const secret of secrets.filter(value => typeof value === 'string' && value.length >= 8)) {
    text = text.split(secret).join('[redacted]')
  }
  text = text
    .replace(/([?&](?:token|key|owner|ownerToken|agentKey|code|password|secret)=)[^&\s"']+/gi, '$1[redacted]')
    .replace(/("(?:ownerToken|agentKey|password|secret|token)"\s*:\s*")[^"]+/gi, '$1[redacted]')
    .replace(/((?:--token|--password|--secret|--key)\s+)\S+/gi, '$1[redacted]')
  return text.slice(-16000)
}

export function qaCommand(file, args, { env = process.env, cwd, timeout = 120000, secrets = [], allowExit1 = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { env, cwd, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', chunk => { stdout = (stdout + chunk).slice(-32768) })
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-32768) })
    const timer = setTimeout(() => {
      child.kill()
      finish({ code: null, signal: 'timeout' })
    }, timeout)
    const finish = result => {
      clearTimeout(timer)
      const currentSecrets = typeof secrets === 'function' ? secrets() : secrets
      const safe = { ...result, stdout: redactQaText(stdout, currentSecrets), stderr: redactQaText(stderr, currentSecrets) }
      console.log(JSON.stringify({ qaCommand: args[0] || file, exitCode: safe.code, signal: safe.signal || null, stdout: safe.stdout, stderr: safe.stderr }))
      if (result.code !== 0 && !(allowExit1 && result.code === 1 && !result.signal)) {
        reject(new Error(`QA command failed (exit ${safe.code ?? safe.signal}): ${safe.stdout}\n${safe.stderr}`))
      }
      else resolve(safe)
    }
    child.once('error', error => finish({ code: null, signal: error.message }))
    child.once('exit', (code, signal) => finish({ code, signal }))
  })
}
