import { readFileSync } from 'node:fs'

export function readLimits(input) {
  const groups = input ?? JSON.parse(readFileSync(new URL('../limits.json', import.meta.url), 'utf8').replace(/^\uFEFF/, ''))
  const L = Object.create(null)
  for (const settings of Object.values(groups)) {
    for (const [k, item] of Object.entries(settings)) {
      const n = item?.value
      const min = ['toolSeconds', 'previewKiB', 'wslSwapGiB', 'specMinP'].includes(k) ? 0 : k === 'cpuCores' ? 0.01 : 1
      if (k in L || !Number.isFinite(n) || n < min || n > 2147483 ||
          (!['cpuCores', 'specMinP'].includes(k) && !Number.isInteger(n))) {
        throw new Error('limits.json · недопустимое или повторное значение ' + k)
      }
      L[k] = n
    }
  }
  for (const key of ["panelPort","panelRefreshSeconds","panelRequestKiB","panelLogKiB","panelHistory","panelParallel","browserSeconds","browserTmpMiB","browserShmMiB","browserChars","browserEvents","browserCookiesKiB","browserDownloadMiB","queueJobs","jobPollMs","retryJobs","toolSeconds","bashSeconds","bashMaxSeconds","parallelJobs","previewKiB","historyRows","uploadMiB","uploadSeconds","argCount","argKiB","frameKiB","harnessMiB","workerMiB","gatewayMiB","cpuCores","pids","tmpMiB","dockerLogMiB","dockerLogFiles","catalogSeconds","searchChars","searchRows","featuredRows","packageRows","workerConnections","gatewayConnections","relayConnections","upstreamSeconds","contextTokens","replyTokens","modelSlots","kvTokens","cacheMiB","cacheMinTokens","specTokens","specMinP","wslMemoryGiB","wslSwapGiB","dockerInfoSeconds","dockerStartSeconds","composeSeconds","loginSeconds","statusSeconds","modelStartSeconds","modelChecks","wslProbeSeconds","healthSeconds","healthStartupSeconds","healthInitialSeconds","healthTimeoutSeconds","healthRetries"]) {
    if (!(key in L)) throw new Error('limits.json · отсутствует ' + key)
  }
  for (const key of ['mobilePort','mobileConnections','mobileHandshakeSeconds','webPreviewReadySeconds','webPreviewMiB','webPreviewRequests','spaceTitleChars','skillZipMiB','skillExtractMiB','skillFiles','skillTextKiB','profileBodyMiB',
      'packageSeconds','packageBuildSeconds','packageDownloadMiB','packageLogKiB','packageHistory','packageListRows','packageBatch','packagePending',
      'filePageRows','filePreviewKiB','fileUploadMiB','fileTransferSeconds','fileTicketSeconds',
      'snapshotReserveMiB','snapshotPollSeconds','snapshotPauseSeconds','snapshotNameChars','snapshotNoteChars',
      'snapshotImageEntries','snapshotImageJsonKiB','snapshotRecoveryAttempts','snapshotRecoveryDelayMs']) {
    if (!(key in L)) throw new Error('limits.json · отсутствует ' + key)
  }
  if (L.mobilePort < 1024 || L.mobilePort > 65535 || L.mobilePort === L.panelPort) throw new Error('Проверьте mobilePort и panelPort')
  if (L.panelPort < 1024 || L.panelPort > 65535) throw new Error('Порт панели должен быть от 1024 до 65535')
  if (L.bashMaxSeconds < L.bashSeconds) throw new Error('bashMaxSeconds < bashSeconds')
  if (L.workerConnections <= L.parallelJobs) throw new Error('workerConnections должен быть больше parallelJobs')
  if (L.frameKiB < 128) throw new Error('Минимальный frameKiB равен 128')
  if (L.specMinP > 1 || L.contextTokens < 1024 || L.replyTokens >= L.contextTokens) throw new Error('Проверьте specMinP, contextTokens и replyTokens')
  return L
}

// Compose supplies the same numeric snapshot to all services. Host-only
// configuration files and their paths are never mounted in a container.
export const L = process.env.BOX_LIMITS ? JSON.parse(process.env.BOX_LIMITS) : null
