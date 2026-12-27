export const packageActions = {
  packageRun: 'Изменение программ',
  packageDecide: 'Решение по запросу агента',
}

const operationNames = {
  create: 'Создание окружения через Builder',
  install: 'Установка', update: 'Обновление', remove: 'Удаление',
  download: 'Загрузка файла', build: 'Сборка из исходников', clean: 'Очистка кэша',
  refresh: 'Обновление каталога', rollback: 'Откат образа',
}
const verbs = {
  install: 'Установить', update: 'Обновить', remove: 'Удалить',
  download: 'Скачать', build: 'Собрать', clean: 'Очистить кэш',
  refresh: 'Обновить каталог', rollback: 'Откатить образ',
}
const managerNames = { pip: 'pip', npm: 'npm', cargo: 'Cargo', go: 'Go', apt: 'APT', download: 'HTTPS', build: 'Сборка' }
const registryExamples = { pip: 'httpx==0.28.1', npm: 'typescript@5.8.3', cargo: 'ripgrep', go: 'example.com/tools/command@v1.0.0', apt: 'jq' }
const systemNames = { cmake: 'CMake', make: 'Make', cargo: 'Cargo', go: 'Go' }
const environmentNames = { harness: 'Harness', office: 'Office', media: 'Media' }
const environmentIcons = { harness: 'layers', node: 'brand-node', python: 'brand-python', kali: 'brand-kali', excel: 'file-text', office: 'files', media: 'monitor' }
const policyFields = [
  ['install', 'Установка и обновление', 'Пакеты языка и пользовательские команды.'],
  ['download', 'Загрузка файлов', 'Прямые HTTPS-ссылки.'],
  ['build', 'Сборка из исходников', 'Код из рабочей папки окружения.'],
  ['remove', 'Удаление', 'Управляемые программы и кэш.'],
  ['system', 'Изменение образа', 'Системные пакеты APT и откат образа.'],
]
const modes = { ask: 'Спрашивать', auto: 'Разрешать автоматически', deny: 'Запретить' }
const profiles = {
  office: ['Office', 'Инструменты для документов, PDF и OCR.', 'files'],
  media: ['Media', 'Инструменты для аудио, видео и изображений.', 'monitor'],
}
const packageOperations = ['install', 'update', 'remove']
const snapshotOperations = [...packageOperations, 'download', 'build', 'rollback']
const tabs = { inventory: 'Установлено', requests: 'Запросы агента', history: 'История', policy: 'Правила агента' }
const pageSize = 25
const formatNames = packages => Array.isArray(packages) ? packages.join(', ') : packages || ''

export function packagePanel({ browse = () => '', page, modal, esc, ico, btn, opt, tag, hint, blank, bytes, label, date, api, run, dialog, error, close, notice, refresh, isDialog }) {
  let project, data, box = 'harness', tab = 'inventory', query = '', scope = 'all', offset = 0
  let historyRows = []
  const boxTitle = name => environmentNames[name] || label(name)
  const actionButton = (title, action, icon = '', cls = '', value = '', disabled = false) => {
    const markup = btn(title, 'program:' + action, icon, cls, value)
    return disabled ? markup.replace('<button ', '<button disabled ') : markup
  }
  function packageSource(entry) {
    if (entry.origin) return entry.origin
    if (entry.installedBy === 'builder') return 'APT · Builder'
    if (entry.source === 'base') return entry.manager === 'apt' ? 'Образ · APT' : 'Базовый образ'
    if (entry.source === 'managed') return managerNames[entry.manager] || 'Рабочее хранилище'
    return entry.source || '—'
  }
  const boxButtons = boxes => '<nav class="program-boxes" aria-label="Окружение">' +
    boxes.map(name => {
      const pending = data?.pendingBoxes?.includes(name)
      return '<button type="button" class="program-box" data-do="program:box" data-val="' + esc(name) +
        '" aria-pressed="' + (name === box) + '">' + ico(environmentIcons[name] || 'box') + esc(boxTitle(name)) +
        (pending ? '<span class="program-pending" aria-label="Есть запросы агента"></span>' : '') + '</button>'
    }).join('') + '</nav>'

  function inventory() {
    const term = query.trim().toLocaleLowerCase()
    const list = (data.packages || []).map((entry, index) => ({ entry, index }))
      .filter(({ entry }) => (scope === 'all' || Boolean(entry.managed) === (scope === 'managed')) &&
        [entry.name, entry.manager, packageSource(entry), entry.version].some(value => String(value ?? '').toLocaleLowerCase().includes(term)))
      .sort((a, b) => Number(Boolean(b.entry.managed)) - Number(Boolean(a.entry.managed)) || a.entry.name.localeCompare(b.entry.name, undefined, { numeric: true }))
    offset = Math.min(offset, Math.max(Math.ceil(list.length / pageSize) - 1, 0) * pageSize)
    const rows = list.slice(offset, offset + pageSize).map(({ entry, index }) =>
      '<tr><th scope="row">' + actionButton(entry.name, 'detail', 'package', 'program-package-name', index) +
        '<small>' + esc(managerNames[entry.manager] || entry.manager || 'Файл') + '</small></th>' +
        '<td data-label="Версия"><code>' + esc(entry.version || '—') + '</code></td>' +
        '<td class="program-source" data-label="Источник">' + esc(packageSource(entry)) + '</td>' +
        '<td class="program-size" data-label="Размер">' + (entry.bytes == null ? '—' : esc(bytes(entry.bytes))) + '</td>' +
        '<td><span class="program-origin ' + (entry.managed ? 'managed' : '') + '">' + (entry.managed ? 'Управляемый' : 'Базовый') + '</span></td></tr>').join('')
    const empty = query || scope !== 'all' ? 'Пакеты по этим условиям не найдены.' :
      data.online ? 'Установленные программы появятся после первой установки.' : 'Список программ доступен после запуска окружения.'
    return (rows ? '<table class="program-table"><thead><tr><th scope="col">Программа</th><th scope="col">Версия</th><th scope="col">Источник</th><th scope="col">Размер</th><th scope="col">Тип</th></tr></thead><tbody>' + rows + '</tbody></table>' : blank(empty)) +
      (list.length > pageSize ? '<div class="program-pagination"><span>' + (offset + 1) + '–' + Math.min(offset + pageSize, list.length) + ' из ' + list.length +
      '</span><div class="row">' + actionButton('Назад', 'listPage', 'arrow-left', '', offset - pageSize, offset === 0) +
      actionButton('Далее', 'listPage', 'arrow-right', '', offset + pageSize, offset + pageSize >= list.length) + '</div></div>' : '')
  }

  function actionRail() {
    const builder = data.builder || {}
    const systemSupported = builder.systemSupported || data.managers?.includes('apt') || builder.canRollback
    const system = systemSupported ? '<section class="card program-side-section"><div class="program-side-heading">' + ico('layers') + '<h3>Системный образ</h3></div>' +
      '<p>APT меняет образ выбранного окружения. Если выполняется задание, операцию нужно повторить после его завершения.</p>' +
      (builder.image ? '<code class="program-image">' + esc(builder.image) + '</code>' : '') +
      (builder.packages?.length ? '<p>Пакеты Builder · ' + esc(formatNames(builder.packages)) + '</p>' : '') +
      '<div class="program-side-actions">' + actionButton('Пакеты APT', 'form', 'package', '', 'apt', !data.online || !data.managers?.includes('apt')) +
      (builder.canRollback ? actionButton('Откатить образ', 'form', 'rotate-cw', '', 'rollback', !data.online) : '') + '</div></section>' : ''
    return '<div class="program-side" role="complementary" aria-label="Действия с программами">' +
      '<section class="card program-side-section"><div class="program-side-heading">' + ico('wrench') + '<h3>Обслуживание</h3></div><div class="program-side-actions">' +
      actionButton('Скачать по HTTPS', 'form', 'download', '', 'download', !data.online) +
      actionButton('Собрать из исходников', 'form', 'code-xml', '', 'build', !data.online) +
      actionButton('Обновить каталог', 'form', 'refresh-cw', '', 'refresh', !data.online) +
      actionButton('Очистить кэш', 'form', 'trash-2', '', 'clean', !data.online) +
      '</div></section>' + system +
      '<section class="card program-side-section"><div class="program-side-heading">' + ico('boxes') + '<h3>Дополнительные окружения</h3></div>' +
      (data.availableProfiles&&!Object.keys(profiles).some(k=>data.availableProfiles.includes(k))?'<p>Администратор может добавить Office и Media в общий выпуск.</p>':'')+
      Object.entries(profiles).filter(([key])=>!data.availableProfiles||data.availableProfiles.includes(key)).map(([key, [title, description, icon]]) => {
        const enabled = data.profiles?.includes(key)
        return '<div class="program-profile"><div class="row">' + ico(icon) + '<strong class="grow">' + title + '</strong>' +
          (enabled ? tag('Подключено') : actionButton('Подключить', 'profile', '', '', key)) +
          '</div><p>' + esc(description) + '</p></div>'
      }).join('') + (data.profiles?.length ? btn(data.availableProfiles?'Окружения':'Сборка и запуск', 'go', 'arrow-right', 'subtle', 'env') : '') + '</section></div>'
  }

  function inventoryPanel() {
    const installed = data.packages || []
    const total = data.totalPackages ?? installed.length
    return '<section class="card program-inventory"><div class="program-inventory-head"><div class="row"><h2 class="grow">Программы <span class="count">' + esc(total) + '</span></h2>' +
      actionButton('Установить пакет', 'form', 'plus', 'primary', 'install', !data.online || !data.managers?.length) +
      '</div><div class="program-filter"><label class="program-search">' + ico('search') +
      '<input type="search" id="program-query" aria-label="Поиск программ" placeholder="Поиск по названию, версии и источнику" value="' + esc(query) +
      '"></label><select id="program-scope" aria-label="Тип программы">' +
      opt('all', 'Все типы', scope) + opt('managed', 'Управляемые', scope) + opt('base', 'Базовые', scope) +
      '</select></div>' + (total > installed.length ? '<p class="muted program-limit">Поиск по ' + installed.length + ' загруженным позициям из ' + esc(total) + '.</p>' : '') +
      '</div><div id="program-results" role="region" aria-label="Установленные программы">' + inventory() + '</div></section>'
  }

  function requestTarget(request) {
    if (request.action === 'create') return [request.name, request.base, request.purpose, formatNames(request.packages)].filter(Boolean).join(' · ')
    return formatNames(request.packages) || request.url || request.source || ''
  }

  function requestsPanel() {
    const pending = data.requests || []
    return '<section class="card"><div class="program-content-heading"><h2>Запросы агента</h2><p>Проверьте программу и назначение операции перед подтверждением.</p></div>' +
      (pending.length ? pending.map(({ id, time, request }) =>
        '<article class="program-event"><span class="logo">' + ico('bot') + '</span><div class="grow"><h3>' +
        esc(operationNames[request.action] || request.action) + '</h3><p>' +
        esc([managerNames[request.manager] || request.manager, requestTarget(request)].filter(Boolean).join(' · ') || boxTitle(box)) +
        '</p><small>' + esc(time ? date(time) : '') + '</small></div>' +
        actionButton('Рассмотреть', 'decision', 'arrow-right', '', id) + '</article>').join('') :
        blank('Для этого окружения нет запросов на подтверждение.')) + '</section>'
  }

  function historyPanel() {
    return '<section class="card"><div class="program-content-heading"><h2>История изменений</h2><p>Действия в окружении и операции Builder с системным образом.</p></div>' +
      (historyRows.length ? historyRows.map((entry, index) =>
        '<article class="program-event"><span class="logo">' + ico(entry.builderEvent ? 'layers' : 'terminal') +
        '</span><div class="grow"><div class="row"><h3>' + esc(operationNames[entry.action] || entry.action) +
        '</h3>' + tag(entry.ok ? 'Выполнено' : 'Ошибка', entry.ok ? '' : 'fail') + '</div><p>' +
        esc([entry.builderEvent ? 'Builder' : entry.installedBy === 'agent' ? 'Агент' : 'Окружение', managerNames[entry.manager], formatNames(entry.packages), entry.image].filter(Boolean).join(' · ')) +
        '</p><small>' + esc(entry.time ? date(entry.time) : '') + '</small></div>' +
        (entry.log || entry.error ? actionButton('Журнал', 'log', 'logs', '', index) : '') + '</article>').join('') : blank('История операций пока пуста.')) + '</section>'
  }

  function policyPanel() {
    if (!data.policy) return '<div class="card">' + blank('Правила окружения пока недоступны.') + '</div>'
    return '<section class="card"><div class="program-content-heading"><h2>Правила агента</h2><p>Правила действуют для «' + esc(boxTitle(box)) +
      '» в проекте «' + esc(project) + '». После сохранения примените настройки запуском проекта.</p></div><form id="program-policy">' +
      policyFields.map(([key, title, description]) => '<label class="program-policy-row"><span><strong>' +
        (box === 'harness' && key === 'system' ? 'Создание окружений</strong><small>Запросы на новые контейнеры через Builder.' : title + '</strong><small>' + description) + '</small></span><select name="' + key + '">' +
        Object.entries(modes).filter(([mode]) => mode !== 'auto' || !['remove', 'system'].includes(key))
          .map(([mode, name]) => opt(mode, name, data.policy[key] || 'ask')).join('') + '</select></label>').join('') +
      (box === 'harness' || data.availableProfiles ? '' : '<label class="program-policy-row program-policy-check"><span><strong>HTTPS для окружения</strong>' +
        '<small>Зависит от общего сетевого режима проекта. У Python отдельная настройка доступа к PyPI.</small>' +
        '</span><input type="checkbox" name="network"' + (data.policy.network ? ' checked' : '') + '></label>') +
      '<div class="program-policy-footer">' + actionButton('Сохранить правила', 'savePolicy', 'save', 'primary') +
      btn('Применить к проекту', 'start', 'refresh-cw') + '</div></form></section>'
  }

  function content() {
    const views = { inventory: inventoryPanel, requests: requestsPanel, history: historyPanel, policy: policyPanel }
    const creations = data.requests?.filter(r => r.request.action === 'create').length
    const banner = tab !== 'requests' && creations ? '<section class="card row"><strong class="grow">Новые окружения на согласовании · ' +
      creations + '</strong>' + actionButton('Запросы агента', 'tab', 'bot', 'primary', 'requests') + '</section>' : ''
    return banner + views[tab]()
  }

  function switchTab(next) {
    tab = next
    for (const button of page.querySelectorAll('[data-do="program:tab"]')) {
      button.setAttribute('aria-pressed', String(button.dataset.val === tab))
    }
    page.querySelector('#program-content').innerHTML = content()
    bindFilters()
  }

  function bindFilters() {
    const search = page.querySelector('#program-query')
    if (!search) return
    search.oninput = () => { query = search.value; offset = 0; updateInventory() }
    page.querySelector('#program-scope').onchange = event => {
      scope = event.target.value
      offset = 0
      updateInventory()
    }
  }

  function updateInventory() {
    page.querySelector('#program-results').innerHTML = inventory()
  }

  function render(boxes) {
    historyRows = [
      ...(data.history || []),
      ...(data.builder?.history || []).map(entry => ({ ...entry, builderEvent: true })),
    ].sort((a, b) => String(b.time).localeCompare(String(a.time)))
    const installed = data.packages || []
    const managed = installed.filter(entry => entry.managed).length
    const pending = data.requests?.length || 0
    const metric = (icon, title, value) => '<div><dt>' + ico(icon) + title + '</dt><dd>' + esc(value) + '</dd></div>'
    page.innerHTML = '<div class="program-page">' + boxButtons(boxes) +
      '<section class="program-overview"><div class="program-overview-heading"><span class="program-overview-icon">' +
      ico(environmentIcons[box] || 'box') + '</span><div class="grow"><h2>' + esc(boxTitle(box)) + '</h2><p>' +
      esc(data.managers?.map(key => managerNames[key] || key).join(' · ') || 'Инструменты и зависимости окружения') + '</p></div>' +
      tag(data.online ? 'Доступно' : 'Недоступно', data.online ? '' : 'bad') + '</div>' +
      '<dl class="program-metrics">' + metric('package', 'Управляемые', managed) +
      metric('hard-drive', 'Пакеты', data.installedBytes == null ? '—' : bytes(data.installedBytes)) +
      metric('database', 'Кэш', data.cacheBytes == null ? '—' : bytes(data.cacheBytes)) + '</dl></section>' +
      (!data.online ? '<div class="program-offline">' + ico('info') + '<p>' +
      esc(data.error || 'Запустите окружение, чтобы посмотреть актуальный список и изменить программы.') + '</p></div>' : '') +
      '<div class="program-tabs" role="group" aria-label="Раздел программ">' + Object.entries(tabs).map(([key, title]) =>
        '<button type="button" data-do="program:tab" data-val="' + key + '" aria-pressed="' + (key === tab) + '">' + title +
        (key === 'requests' && pending ? '<span class="program-request-count">' + pending + '</span>' : '') + '</button>').join('') +
      '</div><div class="program-grid"><div id="program-content">' + content() + '</div>' + actionRail() + '</div></div>'
    bindFilters()
  }

  async function load(nextProject, configuredBoxes, current) {
    if (nextProject !== project) {
      project = nextProject
      box = 'harness'
      tab = 'inventory'
      query = ''
      scope = 'all'
      offset = 0
      data = null
    }
    const boxes = [...new Set(['harness', ...configuredBoxes.map(entry => entry.box)])].filter(name => name !== 'browser')
    if (!boxes.includes(box)) box = 'harness'
    if (!data || data.box !== box || !page.querySelector('.program-page')) {
      page.innerHTML = '<div class="program-page">' + boxButtons(boxes) + blank('Загрузка программ…') + '</div>'
    }
    const result = await api('packageInfo', { box })
    if (!current()) return
    const systemPackages = new Set(result.builder?.packages || [])
    const packages = (result.packages || []).map(entry => entry.manager === 'apt' && systemPackages.has(entry.name) ?
      { ...entry, managed: true, installedBy: 'builder' } : entry)
    data = { ...result, packages }
    render(boxes)
  }

  function packageDetail(index) {
    const entry = data.packages[index]
    if (!entry) return
    const canManage = data.online && data.managers?.includes(entry.manager)
    const fields = [
      ['Менеджер', managerNames[entry.manager] || entry.manager],
      ['Версия', entry.version],
      ['Источник', packageSource(entry)],
      ['Тип', entry.managed ? 'Управляемый' : 'Базовый'],
      ['Размер', entry.bytes == null ? null : bytes(entry.bytes)],
      ['Кем установлен', { agent: 'Агент', user: 'Пользователь', builder: 'Builder' }[entry.installedBy] || entry.installedBy],
    ]
    dialog(entry.name, hint(boxTitle(box)) + '<dl class="program-details">' +
      fields.map(([title, value]) => '<div><dt>' + title + '</dt><dd>' + esc(value || '—') + '</dd></div>').join('') +
      '</dl><div class="actions">' + btn('Закрыть', 'close') +
      (canManage && entry.managed ? actionButton('Обновить', 'entryForm', 'refresh-cw', 'primary', 'update:' + index) : '') +
      (data.online && entry.managed ? actionButton('Удалить', 'entryForm', 'trash-2', 'clean', 'remove:' + index) : '') + '</div>')
  }

  function operationForm(action, preset = {}) {
    if (!data.online) return
    if (action === 'apt') return operationForm('install', { manager: 'apt' })
    if (['clean', 'refresh', 'rollback'].includes(action)) return confirmation({ action, box, packages: [], ...(action === 'rollback' ? { manager: 'apt' } : {}) })
    let fields = ''
    if (packageOperations.includes(action)) {
      const managers = data.managers || []
      const manager = preset.manager || managers[0]
      if (!manager) return
      fields = '<div class="program-form-columns"><label>Операция<select name="action">' +
        packageOperations.map(key => opt(key, operationNames[key], action)).join('') +
        '</select></label><label>Менеджер<select name="manager">' + managers.map(key => opt(key, managerNames[key] || key, manager)).join('') +
        '</select></label></div><label class="field">Имена пакетов<textarea name="packages" required placeholder="' +
        esc(registryExamples[manager] || '') + '">' + esc(preset.packages?.join('\n') || '') + '</textarea></label>' +
        hint('Укажите по одному пакету на строку. Формат версии зависит от менеджера.')
    } else if (action === 'download') {
      fields = '<label>Ссылка HTTPS<input name="url" type="url" placeholder="https://example.com/tool" required value="' + esc(preset.url || '') +
        '"></label><label class="field">Имя файла<input name="filename" placeholder="Из ссылки, если оставить пустым" value="' + esc(preset.filename || '') +
        '"></label><label class="program-check field"><input name="executable" type="checkbox"' + (preset.executable ? ' checked' : '') + '> Сделать файл исполняемым</label>'
    } else {
      fields = '<label for="build-source">Папка исходников</label><div class="path-field"><input id="build-source" name="source" placeholder="src/my-tool" required value="' + esc(preset.source || '') +
        '">' + browse('source', box) + '</div><div class="program-form-columns field"><label>Система сборки<select name="system">' +
        Object.entries(systemNames).map(([key, name]) => opt(key, name, preset.system)).join('') +
        '</select></label><label>Имя команды<input name="name" required placeholder="my-tool" value="' + esc(preset.name || '') + '"></label></div>' +
        hint('Путь указывается относительно рабочей папки выбранного окружения.')
    }
    dialog(packageOperations.includes(action) ? 'Пакеты · ' + boxTitle(box) : operationNames[action] + ' · ' + boxTitle(box),
      '<form class="field" id="program-operation">' + fields + '<div class="actions">' + btn('Отмена', 'close') +
      '<button class="primary" type="submit">' + ico('arrow-right') + 'Проверить изменения</button></div></form>')
    const form = modal.querySelector('#program-operation')
    if (form.elements.manager) form.elements.manager.onchange = event => {
      form.elements.packages.placeholder = registryExamples[event.target.value] || ''
    }
    form.onsubmit = event => {
      event.preventDefault()
      try {
        const input = new FormData(form)
        const request = { box, action: input.get('action') || action, packages: [] }
        if (input.has('manager')) {
          request.manager = input.get('manager')
          request.packages = input.get('packages').split(/\s+/).filter(Boolean)
          if (!request.packages.length) throw Error('Введите хотя бы одно имя пакета.')
        } else if (action === 'download') {
          const url = new URL(input.get('url').trim())
          if (url.protocol !== 'https:' || url.username || url.password) throw Error('Введите ссылку HTTPS без логина и пароля.')
          request.url = url.href
          const filename = input.get('filename').trim()
          if (filename) request.filename = filename
          request.executable = input.has('executable')
        } else {
          request.source = input.get('source').trim()
          request.system = input.get('system')
          request.name = input.get('name').trim()
          if (!request.source || !request.name) throw Error('Укажите папку исходников и имя команды.')
        }
        confirmation(request, null, () => operationForm(action, request))
      } catch (err) {
        error(err)
      }
    }
  }

  function impact(request) {
    const { action, manager } = request
    if (action === 'create') return 'Builder соберёт образ для этого проекта. При сборке может потребоваться интернет. Новых сетевых разрешений окружение не получит. Активные задания отложат подключение до повторного подтверждения. Сохраните работу. Будет пересоздан Harness' +
      (request.base === 'node' ? ' и подключённые контейнеры Chromium' : '') +
      '. Процессы прервутся, файлы в томах и диалоги сохранятся. Снова откройте Harness, при необходимости включите мобильный доступ.'
    if (action === 'rollback') return 'Builder вернёт предыдущий образ и пересоздаст контейнер выбранного окружения. Активное задание может отложить откат.'
    if (manager === 'apt') return 'Builder выполнит операцию APT при сборке нового образа и пересоздаст контейнер выбранного окружения. Активное задание может отложить применение.'
    if (action === 'download') return 'Файл загрузится по HTTPS в хранилище программ окружения.' +
      (request.executable ? ' Файлу будет выдано право на запуск.' : '')
    if (action === 'build') return 'Система сборки выполнит код из указанной папки и добавит собранную программу в окружение.'
    if (action === 'clean') return 'Кэш загрузок будет очищен. Для будущих установок пакеты потребуется скачать заново.'
    if (action === 'refresh') return 'Панель заново соберёт сведения об установленных программах и их версиях.'
    if (action === 'remove') return 'Пакеты будут удалены из окружения. Команды, которые от них зависят, могут перестать работать.'
    if (action === 'update') return 'Менеджер изменит версии указанных пакетов и их зависимостей в выбранном окружении.'
    return 'Менеджер установит указанные пакеты и их зависимости в выбранное окружение.'
  }

  function confirmation(request, approvalId = null, back) {
    const dangerous = ['remove', 'clean', 'rollback'].includes(request.action)
    const values = request.action === 'create' ? [
      ['Проект', project], ['Операция', operationNames.create], ['Новое окружение', request.name],
      ['Основа', request.base], ['Пакеты APT', formatNames(request.packages) || 'Без дополнительных пакетов'],
      ['Причина от агента', request.purpose],
    ] : [['Окружение', boxTitle(request.box)], ['Операция', operationNames[request.action] || request.action],
      ['Менеджер', managerNames[request.manager] || request.manager], ['Пакеты', formatNames(request.packages)],
      ['Ссылка', request.url], ['Имя файла', request.filename], ['Папка исходников', request.source],
      ['Система сборки', systemNames[request.system]], ['Имя команды', request.name]]
    const withSnapshot = snapshotOperations.includes(request.action)
    const snapshot = withSnapshot ? '<div class="program-snapshot"><label class="program-check">' +
      '<input type="checkbox" id="program-snapshot"' + (data.snapshotReady ? '' : ' disabled') +
      '> Создать снапшот перед изменением</label><p>' +
      (data.snapshotReady ? 'Будет сохранён рабочий том этого окружения.' : 'Настройте хранение или запустите окружение, чтобы создать снапшот.') +
      (request.manager === 'apt' ? ' Системный образ откатывается отдельно.' : '') + '</p>' +
      btn('Открыть снапшоты', 'go', 'database', 'subtle', 'snapshots') + '</div>' : ''
    const n = dialog(approvalId ? 'Запрос агента' : 'Подтверждение изменений',
      '<dl class="program-details">' + values.filter(([, value]) => value).map(([title, value]) =>
        '<div><dt>' + title + '</dt><dd>' + esc(value) + '</dd></div>').join('') + '</dl>' +
      '<p class="program-impact">' + ico('info') + '<span>' + esc(impact(request)) + '</span></p>' + snapshot +
      '<div class="actions">' + btn(back ? 'Назад' : 'Отмена', back ? 'program:back' : 'close') +
      (approvalId ? btn('Отклонить', 'program:reject', 'x', 'clean') : '') +
      btn(approvalId ? 'Подтвердить запрос' : verbs[request.action] || 'Подтвердить', 'program:submit', 'check', dangerous ? 'danger' : 'primary') + '</div>')
    const submit = modal.querySelector('[data-do="program:submit"]')
    const reject = modal.querySelector('[data-do="program:reject"]')
    const backButton = modal.querySelector('[data-do="program:back"]')
    if (backButton) backButton.onclick = back
    if (approvalId && !data.online) submit.disabled = true
    const decide = async approve => {
      const snapshot = approve && Boolean(modal.querySelector('#program-snapshot')?.checked)
      submit.disabled = true
      if (reject) reject.disabled = true
      try {
        await (approvalId ? run('packageDecide', { id: approvalId, request, approve, snapshot }) : run('packageRun', { request, snapshot }))
      } catch (err) {
        if (!isDialog(n)) return error(err)
        submit.disabled = approvalId && !data.online
        if (reject) reject.disabled = false
        error(err)
      }
    }
    submit.onclick = () => decide(true)
    if (reject) reject.onclick = () => decide(false)
  }

  function showLog(index) {
    const entry = historyRows[index]
    if (!entry?.log && !entry?.error) return
    dialog('Журнал · ' + (operationNames[entry.action] || entry.action),
      '<p class="hint">' + esc([entry.builderEvent ? 'Builder' : boxTitle(box), entry.time && date(entry.time)].filter(Boolean).join(' · ')) +
      '</p><pre>' + esc([entry.log, entry.error].filter(Boolean).join('\n')) + '</pre><div class="actions">' + btn('Закрыть', 'close') + '</div>', true)
  }

  function settingsConfirmation(title, description, button, callback) {
    const n = dialog(title, hint(description) + '<div class="actions">' + btn('Отмена', 'close') +
      btn(button, 'program:confirm-setting', 'check', 'primary') + '</div>')
    const submit = modal.querySelector('[data-do="program:confirm-setting"]')
    submit.onclick = async () => {
      submit.disabled = true
      try {
        const message = await callback()
        if (!isDialog(n)) return
        close()
        notice(message)
        await refresh()
      } catch (err) {
        if (isDialog(n)) submit.disabled = false
        error(err)
      }
    }
  }

  function savePolicy() {
    const form = page.querySelector('#program-policy')
    const input = new FormData(form)
    const policy = { ...data.policy }
    for (const [key] of policyFields) policy[key] = input.get(key)
    if (box !== 'harness') policy.network = input.has('network')
    const target = box
    settingsConfirmation('Сохранить правила агента', 'Новые правила для «' + boxTitle(target) +
      '» сохранятся в настройках проекта. Чтобы применить их к работающему окружению, запустите проект через панель.', 'Сохранить', async () => {
      await api('packagePolicy', { box: target, policy, confirm: true })
      return 'Правила сохранены. Примените их к проекту.'
    })
  }

  function connectProfile(profile) {
    const entry = profiles[profile]
    if (!entry) return
    if(data.availableProfiles)return run('packageProfile',{profile})
    settingsConfirmation('Подключить ' + entry[0], entry[1] + ' Профиль будет добавлен в конфигурацию окружений. Для запуска соберите образ и примените настройки к проекту.', 'Подключить', async () => {
      await api('packageProfile', { profile, confirm: true })
      return 'Профиль подключён. Соберите образ и запустите проект.'
    })
  }

  async function click(action, value) {
    switch (action) {
      case 'box':
        if (value === box) return
        box = value
        query = ''
        scope = 'all'
        offset = 0
        return refresh(true)
      case 'tab': return switchTab(value)
      case 'listPage':
        offset = Number(value)
        return updateInventory()
      case 'detail': return packageDetail(Number(value))
      case 'form': return operationForm(value)
      case 'entryForm': {
        const [action, index] = value.split(':')
        const entry = data.packages[Number(index)]
        if (!entry) return
        if (action === 'remove' && !data.managers?.includes(entry.manager)) return confirmation({ action, box, packages: [entry.name] })
        return operationForm(action, { manager: entry.manager, packages: [entry.name] })
        return
      }
      case 'decision': {
        const pending = data.requests?.find(entry => String(entry.id) === value)
        if (pending) return confirmation(pending.request, pending.id)
        return
      }
      case 'log': return showLog(Number(value))
      case 'savePolicy': return savePolicy()
      case 'profile': return connectProfile(value)
    }
  }

  return { load, click }
}
