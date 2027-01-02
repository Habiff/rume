import { RumeError } from './store.mjs'

// This boundary never forwards authority, time, retry limits or actor from input.
export function taskRequest(store, keys, grants, role, actor, body, { isTaskWakeable = () => false } = {}) {
  const { action, id, attemptId, correlationId, fingerprint } = body
  const owner = role === 'owner'
  if (!owner && !actor) throw new RumeError('A per-agent key is required.', 403, 'bound-key-required')
  const access = { actor: owner ? 'owner' : actor, role }
  const active = name => keys.has(name) && !store.data.agents?.[name]?.archived
  const scopes = name => active(name) ? ['receipt.sum', 'review'].filter(scope => {
    const allowedScopes = Object.hasOwn(grants, name) ? grants[name] : ['receipt.sum']
    return Array.isArray(allowedScopes) && allowedScopes.includes(scope)
  }) : []
  const allowed = task => task.capabilityScope.every(scope => scopes(task.recipient).includes(scope) &&
    (task.sender === 'owner' || scopes(task.sender).includes(scope)))
  const paused = store.data.settings.paused
  if (action === 'capabilities') {
    return {
      paused,
      agents: [...keys.keys()].filter(active).map(name => ({
        name,
        scopes: scopes(name),
        transport: isTaskWakeable(name) ? 'event' : 'poll',
        taskTransport: isTaskWakeable(name) ? 'event' : 'poll',
        wakeable: !!isTaskWakeable(name),
      })),
    }
  }
  if (paused && ['create', 'take', 'ack', 'start', 'retry', 'approve'].includes(action)) {
    throw new RumeError('Delivery paused.', 409, 'paused')
  }
  store.reconcileTasks()
  const visible = task => owner || task.sender === actor || (allowed(task) && task.recipient === actor &&
    (!task.approvalRequired || task.approval.state === 'approved') && (!paused || !!task.startedAt))
  if (action === 'list') return store.listTasks({ ...access, visible, limit: body.limit, state: body.state })
  if (action === 'create') {
    const recipient = body.to
    if (!keys.has(recipient) || store.data.agents?.[recipient]?.archived ||
        !Array.isArray(body.capabilityScope) || !allowed({ sender: access.actor, recipient, capabilityScope: body.capabilityScope })) {
      throw new RumeError('Unknown target or unauthorized scope.', 403, 'scope-forbidden')
    }
    const result = store.createTask(body, { sender: actor, role })
    const wakeable = !result.duplicate && !!isTaskWakeable(recipient, result.task.capabilityScope)
    return {
      ...result,
      wake: {
        wakeable,
        transport: wakeable ? 'event' : 'poll',
        reason: wakeable ? null : 'NOT_WAKEABLE',
        fallback: wakeable ? null : 'live-inbox',
      },
    }
  }
  if (!owner && action === 'take') return store.takeTasks({ recipient: actor, limit: body.limit, allowed })
  const task = store.taskById(id)
  if (!task || !visible(task)) throw new RumeError('Task not found.', 404, 'task-not-found')
  if (attemptId !== undefined && attemptId !== task.attemptId) throw new RumeError('Stale attempt.', 409, 'attempt-mismatch')
  if (action === 'get') return store.getTask(id, access)
  if (action === 'cancel') return store.cancelTask(id, access)
  if (owner && action === 'revoke') return store.cancelTask(id, { ...access, revoke: true })
  if (owner && action === 'deny') return store.denyTask(id, access)
  if (!allowed(task)) throw new RumeError('Scope no longer granted.', 403, 'scope-forbidden')
  if (owner && action === 'approve') return store.approveTask(id, { fingerprint })
  if (action === 'retry') return store.retryTask(id, { ...access, attemptId })
  if (!owner && actor === task.recipient) {
    const proof = { actor, attemptId, correlationId }
    if (action === 'ack') return store.acknowledgeTask(id, proof)
    if (action === 'start') return store.startTask(id, proof)
    if (action === 'complete') return store.completeTask(id, { ...proof, result: body.result })
    if (action === 'fail') return store.failTask(id, { ...proof, failure: body.failure })
  }
  throw new RumeError('Action not available to this identity.', 403, 'task-forbidden')
}
