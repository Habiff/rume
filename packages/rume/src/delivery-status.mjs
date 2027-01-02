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

// Harness task delivery is a distinct contract: transport delivery does not
// mean execution. Keep the owner's label tied to the durable delivery record.
export function harnessDeliveryStatusForOwner({ state = 'queued', connectorConnected = null } = {}) {
  const normalized = String(state || 'queued')
  switch (normalized) {
    case 'queued':
      return connectorConnected === false
        ? { state: 'Waiting for assistant to connect', delivered: false, terminal: false, reconcile: false }
        : { state: 'Waiting for assistant', delivered: false, terminal: false, reconcile: false }
    case 'delivered':
      return { state: 'Received by assistant — not started yet', delivered: true, terminal: false, reconcile: false }
    case 'acknowledged':
      return { state: 'Accepted by assistant — not started yet', delivered: true, terminal: false, reconcile: false }
    case 'running':
      return { state: 'Assistant is working', delivered: true, terminal: false, reconcile: false }
    case 'unknown':
      return {
        state: 'Outcome unknown — do not resend; reconnect the original assistant to reconcile',
        delivered: true,
        terminal: false,
        reconcile: true,
      }
    case 'completed':
      return { state: 'Completed by assistant', delivered: true, terminal: true, reconcile: false }
    case 'failed':
      return { state: 'Assistant reported failure', delivered: true, terminal: true, reconcile: false }
    case 'cancelled':
      return { state: 'Cancelled', delivered: false, terminal: true, reconcile: false }
    case 'expired':
      return { state: 'Expired', delivered: false, terminal: true, reconcile: false }
    case 'superseded':
      return { state: 'Replaced by a newer attempt', delivered: false, terminal: true, reconcile: false }
    default:
      return { state: 'Needs attention', delivered: false, terminal: false, reconcile: false }
  }
}
