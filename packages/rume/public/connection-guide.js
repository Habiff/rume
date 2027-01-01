(function (root) {
  function initialConnectionGuide() {
    return { state: 'unconnected', delivered: false, acknowledged: false, wake: false, canWake: null, ackId: null, error: null }
  }
  function connectionGuideLabel(guide) {
    const state = guide && guide.state
  if (guide && ['connected', 'offline'].includes(guide.state)) {
      const status = guide.state === 'connected' ? 'Connected.' : 'Offline.'
      if (guide.canWake === false) return `${status} Rume cannot wake the assistant. Open its app to check for messages.`
      if (guide.canWake === true) return `${status} Automatic wake is available.`
      return `${status} Wake availability is unknown.`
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
