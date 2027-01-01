(function (root) {
  function initialConnectionGuide() {
    return { state: 'unconnected', delivered: false, acknowledged: false, wake: false, canWake: null, ackId: null, error: null }
  }
  function connectionGuideLabel(guide) {
    const state = guide && guide.state
    if (guide && guide.canWake === false && state !== 'unconnected' && state !== 'acknowledged' && state !== 'error') {
      return 'This connection cannot wake the assistant. Your message stays queued and is not acknowledged.'
    }
    if (state === 'connected') return 'Connected. A message is not delivered until the assistant receives it.'
    if (state === 'delivered') return 'Delivered to the assistant. Waiting for acknowledgement.'
    if (state === 'acknowledged') return 'Acknowledged. Sending it again will not create another acknowledgement.'
    if (state === 'error') return 'Not delivered. The last attempt failed.'
    if (state === 'retry') return 'Reconnecting. The previous message is not acknowledged yet.'
    return 'Not connected. Choose an app on this computer, then start a new session there.'
  }
  root.connectionGuideLabel = connectionGuideLabel
  root.initialConnectionGuide = initialConnectionGuide
})(typeof globalThis !== 'undefined' ? globalThis : window)
