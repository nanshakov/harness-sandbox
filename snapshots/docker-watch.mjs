import { setTimeout as sleep } from 'node:timers/promises'
import { recover } from './docker.mjs'
import { readLimits } from '../runtime/limits.mjs'
import { existsSync } from 'node:fs'
import { locked } from './state.mjs'

const [project, journal, token] = process.argv.slice(2)
const limits = readLimits()

// The parent holds the project lock. Unexpected termination closes IPC even
// when no signal handler can run. Keep the durable journal for the next CLI
// invocation in case Docker is unavailable or the machine lost power.
process.on('disconnect', async () => {
  for (let attempt = 0; attempt < limits.snapshotRecoveryAttempts; attempt++) {
    if (!existsSync(journal)) return
    try { await locked(() => recover({ project, journal, token })); return }
    catch { await sleep(limits.snapshotRecoveryDelayMs) }
  }
})
process.send?.('ready')
