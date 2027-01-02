// Consumer-visible delivery mapping for the classic owner-room scripts.
(function () {
  function deliveryStatusForOwner(input = {}) {
    const state = String(input.state || 'queued')
    const reason = String(input.reason || '')
    if (state === 'queued') {
      if (input.canWake === false) {
        return { state: 'Queued — Rume cannot wake this assistant. Open its app to check for messages.', delivered: false, reconnect: input.recipientOnline === false }
      }
      if (input.recipientOnline === false) {
        return { state: 'Waiting — assistant offline', delivered: false, reconnect: true }
      }
      return { state: 'Waiting for assistant', delivered: false, reconnect: false }
    }
    if (state === 'delivered') return { state: 'Delivered to assistant', delivered: true }
    if (state === 'cancelled') {
      return { state: reason === 'thread-resolved' ? 'Resolved' : 'Cancelled', delivered: false }
    }
    if (state === 'blocked') return { state: 'Failed — not delivered', delivered: false }
    return { state: 'Needs attention', delivered: false }
  }
  function harnessDeliveryStatusForOwner(input = {}) {
    const state = String(input.state || 'queued')
    if (state === 'queued') {
      const label = input.connectorConnected === false ? 'Waiting for assistant to connect' : 'Waiting for assistant'
      return { state: label, delivered: false, terminal: false, reconcile: false }
    }
    if (state === 'delivered') return { state: 'Received by assistant — not started yet', delivered: true, terminal: false, reconcile: false }
    if (state === 'acknowledged') return { state: 'Accepted by assistant — not started yet', delivered: true, terminal: false, reconcile: false }
    if (state === 'running') return { state: 'Assistant is working', delivered: true, terminal: false, reconcile: false }
    if (state === 'unknown') return { state: 'Outcome unknown — do not resend; reconnect the original assistant to reconcile', delivered: true, terminal: false, reconcile: true }
    if (state === 'completed') return { state: 'Completed by assistant', delivered: true, terminal: true, reconcile: false }
    if (state === 'failed') return { state: 'Assistant reported failure', delivered: true, terminal: true, reconcile: false }
    if (state === 'cancelled') return { state: 'Cancelled', delivered: false, terminal: true, reconcile: false }
    if (state === 'expired') return { state: 'Expired', delivered: false, terminal: true, reconcile: false }
    if (state === 'superseded') return { state: 'Replaced by a newer attempt', delivered: false, terminal: true, reconcile: false }
    return { state: 'Needs attention', delivered: false, terminal: false, reconcile: false }
  }
  globalThis.deliveryStatusForOwner = deliveryStatusForOwner
  globalThis.harnessDeliveryStatusForOwner = harnessDeliveryStatusForOwner
})()
