import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startRumeServer } from '../src/server.mjs'
import { RumeClient } from '../src/client.mjs'
import { secretProof } from '../src/harness.mjs'
import { applyAdapterEvent, connectionGuideLabel, initialConnectionGuide } from '../src/connection-guide.mjs'

const OWNER = 'owner-loopback-guide-0123456789'
const SHARED = 'shared-loopback-guide-key-0123456789'
const KEYS = {
  alpha: 'alpha-loopback-guide-key-0123456789abcd',
  beta: 'beta-loopback-guide-key-0123456789abcd',
}

test('loopback guide connects, acknowledges once, and does not claim wake', async () => {
  const home = mkdtempSync(join(tmpdir(), 'rume-loopback-guide-'))
  let guide = initialConnectionGuide()
  let server
  try {
    server = await startRumeServer({
      home, host: '127.0.0.1', port: 0,
      ownerToken: OWNER, agentKey: SHARED, agentKeys: KEYS,
      taskScopes: { alpha: ['receipt.sum'], beta: ['receipt.sum'] },
      wake: false, updateCheck: false,
    })
    const owner = body => new RumeClient({ url: server.url, ownerToken: OWNER }).request('POST', '/api/harness', { body, auth: 'owner' })
    const agent = body => new RumeClient({ url: server.url, agentKey: KEYS.beta }).request('POST', '/api/harness', { body, auth: 'agent' })
    const registered = await owner({ action: 'register', agent: 'beta', capabilities: ['receipt.sum'], ttlMs: 3_600_000 })
    const challenge = await agent({ action: 'challenge', connectorId: registered.connector.id })
    const session = await agent({
      action: 'connect', connectorId: registered.connector.id,
      nonce: challenge.nonce, proof: secretProof(registered.secret, challenge),
    })
    guide = applyAdapterEvent(guide, { type: 'session-ready', canWake: server.waker != null })
    assert.equal(guide.canWake, false)
    assert.match(connectionGuideLabel(guide), /cannot wake the assistant/)
    assert.equal(guide.acknowledged, false)
    const created = await new RumeClient({ url: server.url, agentKey: KEYS.alpha }).task({
      action: 'create', id: 'loopback-ack-1', to: 'beta', capabilityScope: ['receipt.sum'], payload: { cents: [1] },
    })
    const delivery = server.store.data.harnessDeliveries.find(item => item.taskId === created.task.id)
    assert.notEqual(created.task.state, 'acknowledged')
    assert.equal(guide.ackId, null)
    guide = applyAdapterEvent(guide, { type: 'delivery' })
    const acked = await agent({
      action: 'ack', sessionId: session.sessionId, deliveryId: delivery.id, eventId: delivery.eventId, taskId: created.task.id,
    })
    guide = applyAdapterEvent(guide, { type: 'ack', ackId: delivery.id })
    assert.equal(acked.state, 'acknowledged')
    assert.equal(guide.state, 'acknowledged')
    assert.equal(guide.wake, false)
    assert.equal(server.waker, null)
    const url = server.url
    const connectorId = registered.connector.id
    const secret = registered.secret
    await server.close()
    server = await startRumeServer({
      home, host: '127.0.0.1', port: 0,
      ownerToken: OWNER, agentKey: SHARED, agentKeys: KEYS,
      taskScopes: { alpha: ['receipt.sum'], beta: ['receipt.sum'] },
      wake: false, updateCheck: false,
    })
    assert.notEqual(server.url, url)
    const agent2 = body => new RumeClient({ url: server.url, agentKey: KEYS.beta }).request('POST', '/api/harness', { body, auth: 'agent' })
    const challenge2 = await agent2({ action: 'challenge', connectorId })
    const session2 = await agent2({
      action: 'connect', connectorId, nonce: challenge2.nonce, proof: secretProof(secret, challenge2),
    })
    guide = applyAdapterEvent(guide, { type: 'retry' })
    assert.equal(guide.acknowledged, false)
    guide = applyAdapterEvent(initialConnectionGuide(), { type: 'session-ready' })
    guide = applyAdapterEvent(guide, { type: 'delivery' })
    const again = await agent2({
      action: 'ack', sessionId: session2.sessionId, deliveryId: delivery.id, eventId: delivery.eventId, taskId: created.task.id,
    })
    assert.equal(again.duplicate, true)
    const repeated = applyAdapterEvent(guide, { type: 'ack', ackId: delivery.id })
    assert.equal(applyAdapterEvent(repeated, { type: 'ack', ackId: delivery.id }), repeated)
    assert.equal(server.waker, null)
  } finally {
    await server?.close()
    rmSync(home, { recursive: true, force: true })
  }
})
