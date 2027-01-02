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
  globalThis.deliveryStatusForOwner = deliveryStatusForOwner
})()
