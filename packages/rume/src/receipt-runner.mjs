// One pull cycle. No prompts, tools, shell commands, URLs or model backends.
export async function runReceipt(client, id) {
  const { task } = await client.task({ action: 'get', id })
  if (task.capabilityScope.length !== 1 || task.capabilityScope[0] !== 'receipt.sum') throw new Error('Not a receipt')
  const proof = { id, attemptId: task.attemptId, correlationId: task.correlationId }
  const ack = await client.task({ ...proof, action: 'ack' })
  if (ack.task.state !== 'acknowledged') return ack
  const start = await client.task({ ...proof, action: 'start' })
  if (!start.changed || start.task.state !== 'running') return start
  const totalCents = start.task.payload.cents.reduce((sum, value) => sum + value, 0)
  return client.task({ ...proof, action: 'complete', result: { totalCents } })
}
