// Consumer-visible delivery state: plain language, never the raw receipt blob.
// This is a browser-safe helper loaded by the owner room.
export function deliveryStatusForOwner({ state = 'queued', reason = '', recipientOnline = null } = {}) {
  const normalized = String(state || 'queued')
  switch (normalized) {
    case 'queued':
      if (recipientOnline === false) {
        return { state: 'Waiting — assistant offline', delivered: false, reconnect: true }
      }
      return { state: 'Waiting for assistant', delivered: false, reconnect: false }
    case 'delivered':
      return { state: 'Delivered to assistant', delivered: true }
    case 'cancelled':
      return { state: reason === 'thread-resolved' ? 'Resolved' : 'Cancelled', delivered: false }
    case 'blocked':
      return { state: 'Failed — not delivered', delivered: false }
    default:
      return { state: 'Needs attention', delivered: false }
  }
}

if (typeof window !== 'undefined') window.deliveryStatusForOwner = deliveryStatusForOwner
