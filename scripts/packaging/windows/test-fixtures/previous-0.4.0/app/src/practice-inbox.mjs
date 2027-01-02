import { randomUUID } from 'node:crypto'

// Local synthetic endpoint. Persist the outbox, pickup receipts and replies together.
export function saveInbox(store, messages, connected) {
  const receipts = [...(store.data.practice?.receipts ?? [])]
  const picked = new Map(receipts.map(r => [r.messageId, r]))
  const rows = messages.map(m => {
    if (!connected || m.reply !== null) return m // preserve earlier preview history
    let receipt = picked.get(m.id)
    if (!receipt) {
      receipt = {id:randomUUID(), messageId:m.id, recipient:'practice-helper',
        receivedAt:new Date().toISOString(), reply:`Practice helper received: ${m.text}`}
      receipts.push(receipt)
      picked.set(m.id, receipt)
    }
    return {...m, reply:receipt.reply}
  })
  store.data.practice = {messages:rows, receipts}
  store.persist()
}
