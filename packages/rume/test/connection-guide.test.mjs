import test from 'node:test'
import assert from 'node:assert/strict'
import { applyAdapterEvent, connectionGuideLabel, initialConnectionGuide } from '../src/connection-guide.mjs'

test('synthetic adapter states stay truthful and acknowledgements are idempotent', () => {
  let guide = initialConnectionGuide()
  assert.equal(guide.state, 'unconnected')
  assert.match(connectionGuideLabel(guide), /Not connected/)
  guide = applyAdapterEvent(guide, { type: 'delivery' })
  assert.equal(guide.state, 'error')
  assert.equal(guide.delivered, false)
  guide = applyAdapterEvent(initialConnectionGuide(), { type: 'session-ready' })
  assert.equal(guide.state, 'connected')
  guide = applyAdapterEvent(guide, { type: 'session-ready', canWake: false })
  assert.match(connectionGuideLabel(guide), /cannot wake the assistant/)
  assert.equal(guide.acknowledged, false)
  assert.equal(guide.wake, false)
  guide = applyAdapterEvent(guide, { type: 'delivery' })
  assert.deepEqual({ state: guide.state, delivered: guide.delivered, acknowledged: guide.acknowledged }, {
    state: 'delivered', delivered: true, acknowledged: false,
  })
  const acked = applyAdapterEvent(guide, { type: 'ack', ackId: 'ack-1' })
  const repeat = applyAdapterEvent(acked, { type: 'ack', ackId: 'ack-1' })
  assert.equal(acked.state, 'acknowledged')
  assert.equal(repeat, acked)
  assert.equal(acked.wake, false)
  const retry = applyAdapterEvent(guide, { type: 'retry' })
  assert.equal(retry.state, 'retry')
  assert.equal(retry.acknowledged, false)
  assert.equal(retry.delivered, false)
  const failed = applyAdapterEvent(guide, { type: 'error', reason: 'adapter-down' })
  assert.equal(failed.state, 'error')
  assert.equal(failed.delivered, false)
})
