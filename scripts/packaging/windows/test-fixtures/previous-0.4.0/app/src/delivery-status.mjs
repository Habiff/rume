// Consumer-visible delivery state: plain language, never the raw receipt blob.
// The owner sees the message status based on the actual durable delivery row.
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
