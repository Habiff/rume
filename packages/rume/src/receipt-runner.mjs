// One pull cycle. No prompts, tools, shell commands, URLs or model backends.
export async function runReceipt(client, id) {
  const { task } = await client.task({ action: 'get', id })
  if (task.capabilityScope.length !== 1 || task.capabilityScope[0] !== 'receipt.sum') throw new Error('Not a receipt')
  const proof = { id, attemptId: task.attemptId, correlationId: task.correlationId }
  if (task.state === 'completed') return { task, duplicate: true }
  const totalCents = task.payload.cents.reduce((sum, value) => sum + value, 0)
  if (task.state === 'running' || task.state === 'unknown') {
    return client.task({ ...proof, action: 'complete', result: { totalCents } })
  }
  if (task.state === 'queued') {
    const taken = await client.task({ action: 'take' })
    const current = taken.tasks.find(item => item.id === id)
    if (!current) return taken
    return runReceipt(client, id)
  }
  if (task.state === 'acknowledged') {
    const start = await client.task({ ...proof, action: 'start' })
    if (start.task.state === 'completed') return start
    if (start.task.state === 'running') {
      return client.task({ ...proof, action: 'complete', result: { totalCents } })
    }
    return start
  }
  if (task.state === 'delivered') {
    const ack = await client.task({ ...proof, action: 'ack' })
    if (ack.task.state === 'completed') return ack
    if (ack.task.state !== 'acknowledged') return ack
    const start = await client.task({ ...proof, action: 'start' })
    if (start.task.state === 'completed') return start
    if (start.task.state === 'running') {
      return client.task({ ...proof, action: 'complete', result: { totalCents } })
    }
    return start
  }
  return { task }
}
