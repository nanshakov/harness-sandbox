import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { projectServices } from '../environments.mjs'
import { readLimits } from '../runtime/limits.mjs'
import { applyVolumes, composeName, locked, projectPattern, saveState, state } from '../snapshots/state.mjs'

const cwd = resolve(import.meta.dirname, '..')
const boxPattern = /^[a-z][a-z0-9-]{0,30}$/
const packagePattern = /^[a-z0-9][a-z0-9+.-]{1,63}$/
const imageId = /^sha256:[a-f0-9]{64}$/
const containerId = /^[a-f0-9]{64}$/
const revisionId = /^[a-f0-9-]{36}$/
const supported = new Map([
  ['node-worker', 'node'], ['python-worker', '/opt/box/node'], ['office-worker', 'node'], ['media-worker', 'node'],
  ['excel-worker', '/opt/box/node'],
])
const label = 'io.harness.package-base'
const workerGate = '/links/tools/.harness-package-drain'
const projectLabel = 'com.docker.compose.project'
const serviceLabel = 'com.docker.compose.service'
const actions = new Set(['install', 'update', 'remove', 'rollback'])

function assert(ok, message) {
  if (!ok) throw Error(message)
}

function selection(project, box) {
  assert(typeof project === 'string' && projectPattern.test(project), 'Некорректное имя проекта')
  assert(typeof box === 'string' && boxPattern.test(box), 'Некорректное имя окружения')
  const graph = projectServices(project)
  const service = box + '-tools'
  const target = graph.services[service]?.build?.target
  const node = supported.get(target)
  return {project, box, graph, service, node, target, group:composeName(project),
    prefix:'localhost/harness-packages/' + project + '/' + box + ':',
    harnessGate:'/tmp/.harness-package-drain-' + box}
}

function stateEntry(data, service) {
  return data.packageBuilder?.[service] ?? {}
}

function revision(ref, scope) {
  return !!ref && ref.target === scope.target && typeof ref.image === 'string' && ref.image.startsWith(scope.prefix) &&
    revisionId.test(ref.image.slice(scope.prefix.length)) && typeof ref.id === 'string' && imageId.test(ref.id) &&
    Array.isArray(ref.packages) && ref.packages.every(name => typeof name === 'string' && packagePattern.test(name))
}

export async function builderInfo(project, box) {
  const scope = selection(project, box)
  const data = state(project)
  const entry = stateEntry(data, scope.service)
  const image = data.images[scope.service]
  const known = [entry.current, entry.previous].find(ref => revision(ref, scope) && ref.image === image)
  return {
    history:(entry.history ?? []).slice(0, readLimits().packageHistory), systemSupported:!!scope.node,
    canRollback:!!scope.node && known === entry.current && !!known && revision(entry.previous, scope),
    ...(image && {image}), packages:known?.packages ?? [],
  }
}

function docker(args, {input, seconds, capture, log} = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', args, {cwd, windowsHide:true, stdio:[input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe']})
    let stdout = ''
    let stderr = ''
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; child.kill() }, seconds * 1000)
    child.stdout.setEncoding('utf8').on('data', chunk => {
      if (capture) stdout += chunk
      else log?.(chunk)
      if (stdout.length > 1024 * 1024) child.kill()
    })
    child.stderr.setEncoding('utf8').on('data', chunk => {
      stderr = (stderr + chunk).slice(-4096)
      log?.(chunk)
    })
    child.once('error', error => { clearTimeout(timer); reject(error) })
    child.once('close', code => {
      clearTimeout(timer)
      if (timedOut) return reject(Error('Истёк таймаут Docker · ' + args[0]))
      if (code !== 0) return reject(Error('Docker ' + args[0] + ' · ' + (stderr.trim() || code)))
      resolve(stdout.trim())
    })
    child.stdin?.on('error', error => { if (error.code !== 'EPIPE') { child.kill(); reject(error) } })
    child.stdin?.end(input)
  })
}

function control(L, args, opts) {
  return docker(args, {seconds:L.dockerInfoSeconds, capture:true, ...opts})
}

async function container(scope, L, service) {
  const rows = await control(L, ['container', 'ls', '-aq', '--no-trunc', '--filter', 'label=' + projectLabel + '=' + scope.group,
    '--filter', 'label=' + serviceLabel + '=' + service, '--filter', 'label=com.docker.compose.oneoff=False'])
  if (!rows) return
  assert(containerId.test(rows), 'Ожидался один контейнер службы ' + service)
  const output = await control(L, ['container', 'inspect', '--format',
    `[{{json .Id}},{{json .Image}},{{json .State}},{{json .Mounts}},{{json .Config.User}},{{json .HostConfig.NetworkMode}},{{json .HostConfig.ReadonlyRootfs}},{{json .Config.Labels}}]`, rows])
  const [id, image, status, mounts, user, network, readOnly, labels] = JSON.parse(output)
  assert(id === rows && imageId.test(image) && labels[projectLabel] === scope.group && labels[serviceLabel] === service,
    'Контейнер не принадлежит выбранной службе')
  return {id, image, status, mounts, user, network, readOnly}
}

async function trustedImage(L, tag, scope, stock = false) {
  const output = await control(L, ['image', 'inspect', '--format', '[{{json .Id}},{{json .Os}},{{json .Config}}]', tag])
  const [id, os, config] = JSON.parse(output)
  const command = scope.node === 'node' ? '/opt/box/worker.mjs' : '/opt/box/python.mjs'
  const entrypoint = config?.Entrypoint ?? []
  assert(!stock || (config?.Labels?.[projectLabel] === scope.group && config?.Labels?.[serviceLabel] === scope.service),
    'Базовый образ не принадлежит выбранной службе проекта')
  assert(os === 'linux' && imageId.test(id) && config?.Labels?.[label] === scope.target &&
    config.User === '1000:1000' && config.WorkingDir === '/work' && !config.OnBuild?.length &&
    !Object.keys(config.Volumes ?? {}).length && config.Cmd?.length === 2 &&
    config.Cmd[0] === scope.node && config.Cmd[1] === command &&
    (scope.node === 'node' ? entrypoint.length === 1 && entrypoint[0] === 'docker-entrypoint.sh' : entrypoint.length === 0),
  'Нужен образ выбранного встроенного окружения, собранный текущей версией Harness')
  return id
}

const markerScript = `const fs = require('node:fs');
const [action, path, raw] = process.argv.slice(1);
const marker = JSON.parse(raw);
function read() {
  let fd;
  try { fd = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  try {
    if (!fs.fstatSync(fd).isFile()) throw Error('Invalid maintenance marker');
    const bytes = Buffer.alloc(512);
    return JSON.parse(bytes.toString('utf8', 0, fs.readSync(fd, bytes)));
  } finally { fs.closeSync(fd); }
}
const old = read();
if (action === 'set') {
  if (old) {
    if (!Number.isSafeInteger(old.until) || old.until > Date.now()) throw Error('Maintenance marker already exists');
    fs.unlinkSync(path);
  }
  fs.writeFileSync(path, raw, {flag:'wx', mode:0o644});
} else if (old?.token === marker.token) fs.unlinkSync(path);
`

function marker(L, cid, node, action, path, lease) {
  return control(L, ['exec', cid, node, '-e', markerScript, action, path, JSON.stringify(lease)])
}

const busyScript = `require('node:http').get({socketPath:'/links/tools/rpc.sock',path:'/busy'}, res => {
  if (res.statusCode !== 200) { res.resume(); process.exitCode = 1; return; }
  res.pipe(process.stdout);
}).on('error', () => { process.exitCode = 1; });
`

async function workerState(scope, L, cid) {
  const output = await control(L, ['exec', cid, scope.node, '-e', busyScript])
  const data = JSON.parse(output)
  assert(data.box === scope.box && Number.isSafeInteger(data.busy) && data.busy >= 0 &&
    typeof data.draining === 'boolean', 'Окружение не поддерживает проверку занятости')
  return data
}

async function checkJobs(scope, L, cid) {
  const output = await control(L, ['exec', cid, 'node', '--input-type=module', '-e',
    "import {control} from '/opt/box/jobs.mjs'; console.log(JSON.stringify(await control('package-state',process.argv[1])))",
    scope.box])
  const data = JSON.parse(output)
  assert(data.box === scope.box && data.pending === 0, 'У окружения есть задания в очереди или выполняется команда')
}

function checkService(scope, row) {
  assert(row.user === '1000:1000' && row.network === 'none' && row.readOnly, 'Контейнер запущен с другими настройками изоляции')
  const service = scope.graph.services[scope.service]
  const desired = service.volumes.map(value => {
    const [key, path, mode] = value.split(':')
    return [scope.graph.volumes[key]?.name ?? scope.group + '_' + key, path, mode !== 'ro']
  })
  const volumes = row.mounts.filter(mount => mount.Type !== 'tmpfs')
  assert(volumes.length === desired.length && desired.every(([name, path, rw]) =>
    volumes.some(mount => mount.Type === 'volume' && mount.Name === name && mount.Destination === path && mount.RW === rw)),
  'Подключения контейнера отличаются от настроек проекта. Примените настройки перед управлением пакетами')
}

function aptDockerfile(base, action, packages) {
  // Only names validated by packagePattern and Builder-owned image references reach this template.
  const verify = `for p in ${packages.join(' ')}; do
    apt-cache show --no-all-versions "$p" | grep -Fxq "Package: $p";
  done`
  const install = `apt-get -y --no-remove --no-install-recommends ${action === 'update' ? '--only-upgrade ' : ''}install -- ${packages.join(' ')}`
  const remove = `apt-get -s remove -- ${packages.join(' ')} > /tmp/box-apt-plan;
    awk '/^(Remv|Purg) / {print $2}' /tmp/box-apt-plan | while read -r p; do
      case "$p" in ${packages.join('|')}) ;; *) echo "Would also remove $p"; exit 1 ;; esac;
    done;
    apt-get -y remove -- ${packages.join(' ')};
    rm /tmp/box-apt-plan`
  const protectBase = action === 'install' ? `for p in ${packages.join(' ')}; do
    if [ "$(dpkg-query -W -f='\${db:Status-Status}' -- "$p" 2>/dev/null || true)" = installed ]; then
      echo "Already installed in the base or as a dependency: $p"; exit 1;
    fi;
  done;` : ''
  const verifyResult = `for p in ${packages.join(' ')}; do
    status="$(dpkg-query -W -f='\${db:Status-Status}' -- "$p" 2>/dev/null || true)";
    test "$status" ${action === 'remove' ? '!=' : '='} installed;
  done`
  const run = `
    . /etc/os-release;
    case "$ID:$VERSION_CODENAME" in debian:bookworm|debian:trixie) ;; *) echo 'Unsupported Debian release'; exit 1 ;; esac;
    export DEBIAN_FRONTEND=noninteractive LC_ALL=C;
    printf 'deb [signed-by=/usr/share/keyrings/debian-archive-keyring.gpg] https://deb.debian.org/debian %s main\\n' "$VERSION_CODENAME" "$VERSION_CODENAME-updates" > /tmp/box-apt.list;
    printf 'deb [signed-by=/usr/share/keyrings/debian-archive-keyring.gpg] https://deb.debian.org/debian-security %s-security main\\n' "$VERSION_CODENAME" >> /tmp/box-apt.list;
    printf '%s\\n' 'Dir::Etc::SourceList "/tmp/box-apt.list";' 'Dir::Etc::SourceParts "-";' 'Acquire::Retries "2";' 'Acquire::HTTP::Proxy "DIRECT";' 'Acquire::HTTPS::Proxy "DIRECT";' 'APT::Update::Error-Mode "any";' > /tmp/box-apt.conf;
    export APT_CONFIG=/tmp/box-apt.conf;
    ${action === 'remove' ? remove : `apt-get update; ${verify}; ${protectBase} ${install}`};
    ${verifyResult};
    apt-get clean; rm -rf /var/lib/apt/lists/*; rm /tmp/box-apt.conf /tmp/box-apt.list
  `.trim().replace(/\n\s*/g, ' ')
  return `FROM ${base}\nUSER 0:0\nRUN ${JSON.stringify(['/bin/sh', '-eu', '-c', run])}\nUSER 1000:1000\n`
}

async function healthCheck(scope, L, image, log) {
  const name = 'harness-package-health-' + randomUUID()
  await control(L, ['container', 'create', '--pull=never', '--name', name, '--init', '--network=none', '--read-only',
    '--user=1000:1000', '--cap-drop=ALL', '--security-opt=no-new-privileges:true',
    '--memory=' + L.workerMiB + 'm', '--cpus=' + L.cpuCores, '--pids-limit=' + L.pids,
    '--tmpfs=/work:rw,nosuid,nodev,size=' + L.tmpMiB + 'm,uid=1000,gid=1000,mode=0700',
    '--tmpfs=/links/tools:rw,noexec,nosuid,nodev,size=1m,uid=1000,gid=1000,mode=0700',
    '--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=' + L.tmpMiB + 'm,mode=1777',
    '--env=BOX=' + scope.box, '--env=HOME=/work/.home', '--env=BOX_LIMITS=' + JSON.stringify(L), image])
  try {
    await control(L, ['container', 'start', name])
    const deadline = Date.now() + Math.min(L.packageSeconds, L.healthStartupSeconds + L.healthSeconds * L.healthRetries) * 1000
    for (;;) {
      try {
        await control(L, ['exec', name, scope.node, '/opt/box/ready.mjs', 'worker'])
        break
      } catch (error) {
        const running = await control(L, ['container', 'inspect', '--format', '{{.State.Running}}', name])
        if (running !== 'true' || Date.now() >= deadline) {
          await control(L, ['container', 'logs', '--tail=30', name], {log, capture:false})
          throw Error('Образ не прошёл проверку запуска · ' + error.message)
        }
        await sleep(Math.min(1000, L.jobPollMs))
      }
    }
    const status = await workerState(scope, L, name)
    assert(status.busy === 0 && !status.draining, 'Неверное состояние пробного окружения')
  } finally {
    await control(L, ['container', 'rm', '-f', name])
  }
}

async function rollout(scope, L, ref, log) {
  const service = scope.graph.services[scope.service]
  delete service.build
  Object.assign(service, {image:ref.image, pull_policy:'never'})
  const timeout = Math.min(L.packageSeconds, L.composeSeconds)
  await docker(['compose', '-p', scope.group, '-f', 'compose.yaml', '-f', '-', 'up', '-d', '--no-deps', '--no-build',
    '--pull', 'never', '--force-recreate', '--wait', '--wait-timeout', String(timeout), scope.service], {
    input:JSON.stringify(scope.graph).replaceAll('$', () => '$$'), seconds:timeout + L.dockerInfoSeconds, log,
  })
  const row = await container(scope, L, scope.service)
  assert(row?.image === ref.id && row.status.Health?.Status === 'healthy', 'Выбранное окружение не прошло проверку после переключения')
  checkService(scope, row)
  const status = await workerState(scope, L, row.id)
  assert(status.draining && !status.busy, 'Блокировка заданий не сохранилась после переключения')
}

function requestedPackages(L, request) {
  assert(request.manager === 'apt' && actions.has(request.action) && Array.isArray(request.packages) &&
    request.packages.length <= L.packageBatch && request.packages.every(value => typeof value === 'string' && packagePattern.test(value)),
  'Нужны имена пакетов Debian APT без версий, путей и аргументов')
  const packages = [...new Set(request.packages)]
  assert(request.action === 'rollback' ? packages.length === 0 : request.action === 'update' || packages.length > 0,
    'Укажите пакеты для выбранной операции')
  return packages
}

export async function buildPackage(project, request, report = console.log) {
  const L = readLimits()
  const scope = selection(project, request?.box)
  const {action} = request
  const packages = requestedPackages(L, request)
  assert(scope.node, 'Управление APT доступно для встроенных окружений Node, Python, Office, Media и Excel')
  return locked(async () => {
    const data = state(project)
    const entry = stateEntry(data, scope.service)
    const activeTag = data.images[scope.service]
    const known = [entry.current, entry.previous].find(ref => revision(ref, scope) && ref.image === activeTag)
    const row = {time:new Date().toISOString(), action, box:scope.box, packages, ok:false}
    let log = ''
    const emit = chunk => {
      const clean = chunk.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
      const retained = Buffer.from(log + clean)
      log = retained.subarray(Math.max(0, retained.length - L.packageLogKiB * 1024)).toString()
      report(clean.trimEnd())
    }
    const save = (next, images = data.images) => {
      saveState(project, {...data, images, packageBuilder:{...data.packageBuilder, [scope.service]:{
        ...next, history:[{...row, log}, ...(entry.history ?? [])].slice(0,L.packageHistory),
      }}})
    }
    const lease = {token:randomUUID(), until:0}
    let original, candidate, basePin, worker, harness, gateWorker, gateHarness, attempted, committed, recoveryNeeded
    try {
      assert(!data.pending, 'Сначала запустите восстановленный проект через менеджер')
      assert(!activeTag || known, 'Активный образ выбран снимком. Для APT нужен локальный встроенный образ или образ Builder')
      applyVolumes(scope.graph, project)
      worker = await container(scope, L, scope.service)
      assert(worker, 'Сначала запустите выбранное окружение в этом проекте')
      assert(!worker.status.Paused && !worker.status.Restarting, 'Контейнер остановлен на паузу или перезапускается')
      checkService(scope, worker)
      if (worker.status.Running) {
        const status = await workerState(scope, L, worker.id)
        assert(!status.busy && !status.draining, 'Окружение занято. Повторите после завершения заданий')
        harness = await container(scope, L, 'harness')
        if (harness?.status.Running) await checkJobs(scope, L, harness.id)
      }
      const stock = scope.group + '-' + scope.service + ':latest'
      const base = await trustedImage(L, activeTag ?? stock, scope, !activeTag)
      assert((!worker.status.Running || worker.image === base) && (!known || known.id === base),
        'Активный контейнер использует другой образ. Примените настройки проекта')
      const installed = known?.packages ?? []
      if (action === 'rollback') {
        assert(known && known === entry.current && revision(entry.previous, scope), 'Предыдущий образ Builder недоступен')
        assert(await trustedImage(L, entry.previous.image, scope) === entry.previous.id, 'Предыдущий образ Builder изменился')
        original = known
        candidate = entry.previous
      } else {
        const selected = action === 'update' && !packages.length ? installed : packages
        assert(selected.length > 0, 'У окружения нет установленных через Builder пакетов')
        assert(selected.length <= L.packageBatch, 'Укажите не более ' + L.packageBatch + ' пакетов за одну операцию')
        if (action === 'install') assert(selected.every(name => !installed.includes(name)), 'Пакет уже установлен через Builder')
        else assert(selected.every(name => installed.includes(name)), 'Операция доступна только для пакетов, установленных через Builder')
        row.packages = selected
        basePin = scope.prefix + randomUUID()
        await control(L, ['image', 'tag', base, basePin])
        original = known ?? {image:basePin, id:base, packages:[], target:scope.target}
        const image = scope.prefix + randomUUID()
        const next = action === 'install' ? [...installed, ...selected] : installed.filter(name => action !== 'remove' || !selected.includes(name))
        candidate = {image, packages:next, target:scope.target}
        emit('Сборка производного образа для ' + scope.box)
        await docker(['build', '--pull=false', '--no-cache', '--progress=plain', '--tag', image,
          ...(action === 'remove' ? ['--network=none'] : []),
          ...['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY', 'FTP_PROXY'].flatMap(name =>
            ['--build-arg', name + '=', '--build-arg', name.toLowerCase() + '=']), '-'], {
          input:aptDockerfile(basePin, action, selected), seconds:L.packageBuildSeconds, log:emit,
        })
        candidate.id = await trustedImage(L, image, scope)
      }
      emit('Проверка образа в изолированном контейнере')
      await healthCheck(scope, L, candidate.image, emit)
      const current = await container(scope, L, scope.service)
      assert(current?.id === worker.id && current.status.Running === worker.status.Running &&
        current.status.StartedAt === worker.status.StartedAt, 'Контейнер изменился во время сборки')
      if (worker.status.Running) {
        lease.until = Date.now() + (2 * Math.min(L.packageSeconds, L.composeSeconds) + 10 * L.dockerInfoSeconds) * 1000
        if (harness?.status.Running) {
          gateHarness = true
          await marker(L, harness.id, 'node', 'set', scope.harnessGate, lease)
        }
        gateWorker = true
        await marker(L, worker.id, scope.node, 'set', workerGate, lease)
        const status = await workerState(scope, L, worker.id)
        assert(status.draining && !status.busy, 'Окружение занято. Повторите после завершения заданий')
        if (gateHarness) await checkJobs(scope, L, harness.id)
        attempted = true
        emit('Переключение окружения ' + scope.box)
        await rollout(scope, L, candidate, emit)
      } else emit('Образ будет подключён при следующем запуске окружения')
      row.ok = true
      row.image = candidate.image
      save({current:candidate, previous:original}, {...data.images, [scope.service]:candidate.image})
      committed = true
    } catch (error) {
      if (attempted) {
        try {
          emit('Восстановление предыдущего образа')
          await rollout(scope, L, original, emit)
          emit('Предыдущий образ запущен и прошёл проверку')
        } catch (rollbackError) {
          recoveryNeeded = true
          error = new AggregateError([error, rollbackError], error.message + ' · Восстановление: ' + rollbackError.message)
        }
      }
      row.ok = false
      delete row.image
      emit(error.message)
      if (recoveryNeeded) save({...entry, current:original}, {...data.images, [scope.service]:original.image})
      else save(entry)
      throw error
    } finally {
      if (gateWorker) {
        try {
          const current = await container(scope, L, scope.service)
          if (current?.status.Running) await marker(L, current.id, scope.node, 'clear', workerGate, lease)
        } catch (error) { report('Снятие блокировки окружения по таймауту · ' + error.message) }
      }
      if (gateHarness) {
        try { await marker(L, harness.id, 'node', 'clear', scope.harnessGate, lease) }
        catch (error) { report('Снятие блокировки очереди по таймауту · ' + error.message) }
      }
      const obsolete = [
        ...(action !== 'rollback' && candidate && !committed ? [candidate.image] : []),
        ...(basePin && (!original || basePin !== original.image || (!committed && !recoveryNeeded)) ? [basePin] : []),
      ]
      for (const tag of obsolete) {
        try { await control(L, ['image', 'rm', tag]) }
        catch (error) { if (!/No such image/i.test(error.message)) report(error.message) }
      }
    }
    return builderInfo(project, scope.box)
  })
}
