import net from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'

export function portOccupied(port, signal) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port })
    const finish = (value) => { socket.destroy(); signal?.removeEventListener('abort', abort); resolve(value) }
    const abort = () => finish(true)
    socket.once('connect', () => finish(true))
    socket.once('error', (error) => finish(error.code !== 'ECONNREFUSED'))
    socket.setTimeout(800, () => finish(true))
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) abort()
  })
}

// Scope owns startup cancellation and only the child that it created.
export function attachRelay(ctx, { port, script, cwd }) {
  return ctx.effect(() => {
    const abort = new AbortController()
    let child
    let exited = false
    const startup = (async () => {
      if (await portOccupied(port, abort.signal)) {
        if (!abort.signal.aborted) ctx.logger.info('Qwen relay: port already occupied; leaving existing service untouched')
        return
      }
      if (abort.signal.aborted) return
      const executable = await ctx.subprocess.resolveExecutable('node', undefined, abort.signal)
      if (abort.signal.aborted) return
      child = ctx.subprocess.spawn({
        argv: [executable, script], cwd,
        stdio: { stdin: 'ignore', stdout: 'inherit', stderr: 'inherit' },
        graceMs: 2000, signal: abort.signal,
        env: { QWEN_RELAY_PREDIAL: '0', QWEN_RELAY_UPSTREAM: undefined, NODE_OPTIONS: undefined },
      })
      child.done.then((outcome) => {
        exited = true
        if (!abort.signal.aborted) ctx.logger.warn(`Qwen relay exited (code ${outcome.exitCode}); no automatic retry`)
      }, () => {
        exited = true
        if (!abort.signal.aborted) ctx.logger.warn('Qwen relay failed to start')
      })
      for (let attempt = 0; attempt < 30 && !exited && !abort.signal.aborted; attempt++) {
        if (await portOccupied(port, abort.signal)) {
          if (!abort.signal.aborted && !exited) ctx.logger.info(`Qwen relay: listener available at 127.0.0.1:${port} (predial off)`)
          return
        }
        await delay(100, undefined, { signal: abort.signal })
      }
      if (!abort.signal.aborted && !exited) {
        ctx.logger.warn('Qwen relay readiness timed out; stopping owned child')
        child.terminate()
      }
    })().catch(() => {
      if (!abort.signal.aborted) ctx.logger.warn('Qwen relay startup failed; check Node installation and relay dependencies')
    })
    return async () => {
      abort.abort()
      await startup
      if (child) {
        child.terminate()
        await child.done.catch(() => {})
        await child.waitForExit()
      }
    }
  })
}
