const STATES = new Set(['unconnected', 'connected', 'delivered', 'acknowledged', 'error', 'retry'])

export function initialConnectionGuide() {
  return { state: 'unconnected', delivered: false, acknowledged: false, wake: false, canWake: null, ackId: null, error: null }
}

export function connectionGuideLabel(guide = initialConnectionGuide()) {
  if (guide.canWake === false && guide.state !== 'unconnected' && guide.state !== 'acknowledged' && guide.state !== 'error') {
    return 'This connection cannot wake the assistant. Your message stays queued and is not acknowledged.'
  }
  switch (guide.state) {
    case 'unconnected':
      return 'Not connected. Choose an app on this computer, then start a new session there.'
    case 'connected':
      return 'Connected. A message is not delivered until the assistant receives it.'
    case 'delivered':
      return 'Delivered to the assistant. Waiting for acknowledgement.'
    case 'acknowledged':
      return 'Acknowledged. Sending it again will not create another acknowledgement.'
    case 'error':
      return 'Not delivered. The last attempt failed.'
    case 'retry':
      return 'Reconnecting. The previous message is not acknowledged yet.'
    default:
      return 'Needs attention.'
  }
}

export function applyAdapterEvent(guide, event = {}) {
  const current = { ...initialConnectionGuide(), ...guide }
  const type = String(event.type || '')
  if (type === 'session-ready') {
    return { ...current, state: 'connected', error: null, wake: false, canWake: event.canWake === true }
  }
  if (type === 'delivery') {
    if (current.state === 'unconnected') return { ...current, state: 'error', delivered: false, error: 'no-session' }
    return { ...current, state: 'delivered', delivered: true, acknowledged: false, ackId: null, wake: false }
  }
  if (type === 'ack') {
    if (!event.ackId) return { ...current, state: 'error', acknowledged: false, error: 'ack-without-delivery' }
    if (guide && guide.ackId === event.ackId) return guide
    if (current.state !== 'delivered') return { ...current, state: 'error', acknowledged: false, error: 'ack-without-delivery' }
    return { ...current, state: 'acknowledged', acknowledged: true, delivered: true, ackId: event.ackId, wake: event.wake === true }
  }
  if (type === 'error') {
    return { ...current, state: 'error', delivered: false, acknowledged: false, wake: false, error: event.reason || 'failed' }
  }
  if (type === 'retry') {
    return { ...current, state: 'retry', delivered: false, acknowledged: false, wake: false }
  }
  if (!STATES.has(current.state)) return initialConnectionGuide()
  return current
}
