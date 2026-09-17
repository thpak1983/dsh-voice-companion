// DSH 0.1.6 host: own the local relay alongside the Web plugin.
// No key is read from disk. The browser sends its configured key when connecting.
import { fileURLToPath } from 'node:url'
import { attachRelay } from './relay-lifecycle.js'

export const name = 'dsh-voice-companion'
export const inject = ['subprocess']

export function apply(ctx) {
  attachRelay(ctx, {
    port: 3081,
    script: fileURLToPath(new URL('../tools/relay.js', import.meta.url)),
    cwd: fileURLToPath(new URL('../tools/', import.meta.url)),
  })
}
