// Test helper native-host process used to prove the real IPC adapter.
import readline from 'node:readline'

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
const send = value => process.stdout.write(`${JSON.stringify(value)}\n`)
send({ event: 'ready', pid: process.pid })
rl.on('line', line => {
  const message = JSON.parse(line)
  if (message.method === 'create') send({ id: message.id, result: { view: 'view-1', title: message.params.title } })
  else if (message.method === 'load') send({ id: message.id, result: { loaded: message.params.url } })
  else if (message.method === 'show') send({ id: message.id, result: { visible: true } })
  else if (message.method === 'hide') send({ id: message.id, result: { visible: false } })
  else if (message.method === 'close') {
    send({ id: message.id, result: { closed: true } })
    send({ event: 'closed' })
    setTimeout(() => process.exit(0), 5).unref()
  } else send({ id: message.id, error: { message: 'unknown' } })
})
