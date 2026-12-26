// A second dialog keeps the calling form and its unsaved fields intact.
export function pathPicker({ api, ico, esc, btn }) {
  const button = (mode, box = '') => btn('Обзор', 'browse', 'folder-open', 'browse-path', mode + ':' + box)

  async function open(trigger) {
    const field = trigger.closest('.path-field').querySelector('input')
    const [mode, box] = trigger.dataset.val.split(':')
    const source = mode === 'source', exporting = mode === 'export', either = mode === 'either'
    const base = box === 'harness' ? '/home/node/workspace' : '/work'
    const title = source ? 'Исходники · ' + box : exporting ? 'Куда экспортировать' :
      either ? 'Файл или папка на компьютере' : 'Папка на компьютере'
    const choose = (text, action, icon, value = '') => '<button type="button" data-pick="' + action +
      '" data-value="' + esc(value) + '">' + (icon ? ico(icon) : '') + '<span>' + esc(text) + '</span></button>'
    const dialog = document.createElement('dialog')
    dialog.className = 'wide path-picker'
    dialog.setAttribute('aria-labelledby', 'pick-title')
    dialog.innerHTML = '<div class="row"><h2 class="grow" id="pick-title">' + esc(title) + '</h2>' +
      '<button class="icon" data-pick="cancel" aria-label="Закрыть">' + ico('x') + '</button></div>' +
      '<div class="pick-places"></div><div class="pick-location">' + choose('Вверх','up','arrow-left') +
      '<code dir="auto"></code></div><div class="pick-tools">' +
      '<input type="search" aria-label="Поиск в текущей папке" placeholder="Поиск в текущей папке" maxlength="255">' +
      '<label><input type="checkbox">Скрытые</label></div>' +
      '<div class="pick-list" aria-live="polite"></div><div class="pick-pages"></div>' +
      (exporting || mode === 'storage' ? '<label class="pick-name">Новая подпапка' +
        (exporting ? '' : ' (необязательно)') + '<input autocomplete="off" placeholder="Имя папки"></label>' : '') +
      '<div class="actions">' + choose('Отмена', 'cancel') + '<button class="primary" data-pick="accept" disabled>' +
      (exporting ? 'Подставить путь' : 'Выбрать эту папку') + '</button></div>'
    const $ = sel => dialog.querySelector(sel)
    const search = $('[type=search]'), hidden = $('[type=checkbox]'), list = $('.pick-list')
    const name = $('.pick-name input'), accept = $('[data-pick=accept]')
    const original = field.value.trim().replace(/^"(.*)"$/, '$1')
    if (exporting) name.value = original.split(/[\\/]/).pop() || 'snapshot-' + new Date().toISOString().replace(/\D/g, '').slice(0,14)
    let current, page = 0, places = [], version = 0, debounce, ready = false
    const join = entry => current.path + (current.path.endsWith(current.sep) ? '' : current.sep) + entry
    const finish = path => {
      if (!field.isConnected) return dialog.close()
      field.value = path
      field.dispatchEvent(new Event('input', { bubbles: true }))
      field.dispatchEvent(new Event('change', { bubbles: true }))
      dialog.close()
      field.focus()
      field.setSelectionRange(path.length, path.length)
    }
    function renderPlaces() {
      $('.pick-places').innerHTML = places.map((p,i) => choose(p.name, 'place', p.drive ? 'hard-drive' : 'folder', i)).join('')
    }
    async function read(path, initial) {
      const options = { page, hidden: hidden.checked, filter: search.value }
      if (!source) return api('listPaths', { ...options, path, initial, mode: either ? 'either' : 'directory' })
      const parts = path ? path.split('/') : []
      const result = await api('list', { ...options, box, directories: true,
        parts: box === 'harness' ? ['workspace', ...parts] : parts }, '/files')
      return { ...result, path, parent: parts.slice(0,-1).join('/'), sep: '/' }
    }
    async function load(path, initial = false) {
      clearTimeout(debounce)
      const n = ++version
      ready = false
      accept.disabled = true
      $('[data-pick=up]').disabled = true
      list.innerHTML = '<p class="blank">Открываем папку…</p>'
      $('.pick-pages').replaceChildren()
      try {
        const data = await read(path, initial)
        if (!dialog.open || n !== version) return
        current = data
        ready = true
        if (data.places) { places = data.places; renderPlaces() }
        for (const b of dialog.querySelectorAll('[data-pick=place]')) {
          b.setAttribute('aria-current', String(places[b.dataset.value].path === data.path))
        }
        const address = source ? base + (path ? '/' + path : '') : data.path
        $('code').textContent = address
        $('code').title = address
        $('[data-pick=up]').disabled = data.parent === data.path
        accept.disabled = !source && !exporting && (data.path === data.parent && !name?.value.trim())
        list.innerHTML = data.entries.map(({name, kind}, index) =>
          choose(name,'entry',kind === 'dir' ? 'folder' : 'file-text', index)).join('') ||
          '<p class="blank">' + (search.value ? 'Ничего не найдено' : either ? 'Здесь пока пусто' : 'Вложенных папок нет') + '</p>'
        list.scrollTop = 0
        const pages = Math.ceil(data.total/data.rows)
        $('.pick-pages').innerHTML = '<span class="muted grow">' + (either ? 'Нажмите на файл или откройте папку' : 'Папок · ' + data.total) +
          '</span>' + (pages > 1 ? (page ? choose('Назад','prev','arrow-left') : '') +
          '<span>' + (page + 1) + ' / ' + pages + '</span>' + (page + 1 < pages ? choose('Далее','next','arrow-right') : '') : '')
      } catch (e) {
        if (!dialog.open || n !== version) return
        if (initial && path) return load('', true)
        list.innerHTML = '<p class="error">' + esc(e.message) + '</p>'
        if (current) $('.pick-pages').innerHTML = choose('Вернуться в папку', 'retry', 'arrow-left')
        else $('.pick-pages').innerHTML = choose('Повторить', 'retry', 'refresh-cw')
      }
    }
    function navigate(path) {
      page = 0
      search.value = ''
      return load(path)
    }
    dialog.onclick = event => {
      const control = event.target.closest('[data-pick]')
      if (!control) return
      const value = Number(control.dataset.value)
      switch (control.dataset.pick) {
        case 'cancel': return dialog.close()
        case 'place': return navigate(places[value].path)
        case 'up': return navigate(current.parent)
        case 'retry': return current ? navigate(current.path) : load('', true)
        case 'prev': page--; return load(current.path)
        case 'next': page++; return load(current.path)
        case 'entry': {
          const item = current.entries[value]
          const path = source && !current.path ? item.name : join(item.name)
          return item.kind === 'dir' ? navigate(path) : finish(path)
        }
        case 'accept': {
          const child = name?.value.trim()
          if (name && ((exporting && !child) || child === '.' || child === '..' || /[\\/\x00-\x1f]/.test(child) ||
              (current.sep === '\\' && /[:*?"<>|]|[. ]$/.test(child)))) {
            name.setCustomValidity('Введите одно имя новой папки без пути')
            return name.reportValidity()
          }
          return finish(child ? join(child) : current.path || '.')
        }
      }
    }
    if (name) name.oninput = () => {
      name.setCustomValidity('')
      if (ready && !exporting && current.parent === current.path) accept.disabled = !name.value.trim()
    }
    search.oninput = () => {
      if (!current) return
      page = 0
      clearTimeout(debounce)
      debounce = setTimeout(() => load(current.path), 350)
    }
    hidden.onchange = () => { if (current) { page = 0; load(current.path) } }
    dialog.onclose = () => { clearTimeout(debounce); dialog.remove() }
    document.body.append(dialog)
    dialog.showModal()
    search.focus()
    if (source) { places = [{ name: base, path: '' }]; renderPlaces() }
    await load(source && original === '.' ? '' : original, true)
  }
  return { button, open }
}
