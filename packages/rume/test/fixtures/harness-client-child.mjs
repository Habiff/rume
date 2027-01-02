// External-process harness fixture. Synthetic credentials only; no provider,
// model, vendor harness, credential file or non-loopback network access.
import { writeFileSync } from 'node:fs'
import { HarnessClient } from '../../src/harness-client.mjs'

const [configPath, receiptPath] = process.argv.slice(2)
if (!configPath || !receiptPath) throw new Error('config and receipt paths are required')
const config = JSON.parse(await (await import('node:fs/promises')).readFile(configPath, 'utf8'))
const client = new HarnessClient({
  url: config.url,
  agentKey: config.agentKey,
  connectorId: config.connectorId,
  secret: config.secret,
})

try {
  const session = await client.connect()
  if (config.mode === 'start-only') {
    const events = await client.poll({ wait: 2, limit: 20 })
    if (events.length !== 1) throw new Error(`expected one delivered event, got ${events.length}`)
    const event = events[0]
    if (event.taskId !== config.expectedTaskId) throw new Error('unexpected task delivered')
    const ack = await client.ack(event)
    const start = await client.start(event)
    writeFileSync(receiptPath, JSON.stringify({
      mode: config.mode,
      session: { agent: session.agent, connectorId: session.connectorId, capabilities: session.capabilities },
      event, ack, start,
    }, null, 2), { mode: 0o600 })
  } else if (config.mode === 'reconcile-complete') {
    const events = await client.poll({ wait: 0, limit: 20 })
    if (events.length !== 0) throw new Error('unknown execution must not be redelivered as fresh work')
    const result = await client.complete(config.event, { totalCents: 700 }, 'inflight-crash-result')
    const after = await client.poll({ wait: 0, limit: 20 })
    writeFileSync(receiptPath, JSON.stringify({
      mode: config.mode,
      session: { agent: session.agent, connectorId: session.connectorId, capabilities: session.capabilities },
      result,
      after,
    }, null, 2), { mode: 0o600 })
  } else if (config.mode === 'reconnect') {
    if (Number.isSafeInteger(config.cursor)) client.cursor = config.cursor
    const heartbeat = await client.heartbeat()
    const after = await client.poll({ wait: 0, limit: 20 })
    writeFileSync(receiptPath, JSON.stringify({
      mode: config.mode,
      session: { agent: session.agent, connectorId: session.connectorId, capabilities: session.capabilities },
      after,
      heartbeat: { ok: heartbeat.ok, agent: heartbeat.agent, connectorId: heartbeat.connectorId },
    }, null, 2), { mode: 0o600 })
  } else {
    let callbacks = null
    const events = await client.runOnce({
      wait: 2,
      onEvent: async (event, active) => {
        if (event.taskId !== config.expectedTaskId) throw new Error('unexpected task delivered')
        if (event.attemptId !== config.expectedAttemptId) throw new Error('unexpected attempt delivered')
        if (event.correlationId !== config.expectedCorrelationId) throw new Error('unexpected correlation delivered')
        const ack = await active.ack(event)
        const start = await active.start(event)
        callbacks = { ack, start }
        const totalCents = event.payload.cents.reduce((sum, value) => sum + value, 0)
        return {
          result: { totalCents },
          idempotencyKey: `result-${event.taskId}`,
        }
      },
    })
    if (events.length !== 1) throw new Error(`expected one delivered event, got ${events.length}`)
    const event = events[0]
    const totalCents = event.payload.cents.reduce((sum, value) => sum + value, 0)
    const replay = await client.complete(
      event,
      { totalCents },
      `result-${event.taskId}`,
    )
    const after = await client.poll({ wait: 0, limit: 20 })
    writeFileSync(receiptPath, JSON.stringify({
      mode: config.mode,
      session: { agent: session.agent, connectorId: session.connectorId, capabilities: session.capabilities },
      event: {
        id: event.id,
        taskId: event.taskId,
        deliveryId: event.deliveryId,
        attemptId: event.attemptId,
        correlationId: event.correlationId,
        capabilityScope: event.capabilityScope,
        payload: event.payload,
      },
      callbacks,
      replay,
      after,
    }, null, 2), { mode: 0o600 })
  }
} finally {
  client.close()
}
