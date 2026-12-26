export function mobilePanel({ page, modal, esc, btn, opt, tag, hint, date, section, api, dialog, close, notice, go, confirmAction, isDialog }) {
  const request = (op, data = {}) => api('mobile', { op, confirm: op !== 'status', ...data })
  let current
  async function load(project, valid) {
    page.innerHTML = '<div class="blank">Проверяем DSH Mobile…</div>'
    const state = await request('status')
    if (!valid()) return
    const { listener, interfaces, devices, port, error } = state
    const on = listener?.project === project
    current = { ...state, project }
    const blocked = listener && !on
    const connection = on
      ? '<strong class="mobile-address">' + esc(listener.address + ':' + listener.port) + '</strong>' +
        hint('Телефон должен быть в той же подсети. Для первого входа отсканируйте одноразовый QR-код в DSH Mobile.') +
        '<div class="actions">' + btn('Выключить доступ', 'phone:disable', 'power') +
        (error ? '' : btn('Показать QR-код', 'phone:pair', 'smartphone', 'primary')) + '</div>'
      : blocked ? hint('Сначала выключите доступ в проекте «' + listener.project + '».')
      : error ? '' : !interfaces.length ? hint('Нет подходящего адреса. Подключите компьютер к домашней сети.')
      : '<label class="field">Интерфейс компьютера<select id="phone-address"><option value="">Выберите Wi-Fi или Ethernet</option>' +
        interfaces.map(x => opt(x.address, x.name + ' · ' + x.address + '/' + x.prefix)).join('') + '</select></label>' +
        hint('Порт ' + port + ' будет доступен только в выбранной подсети. Используйте доверенную сеть.') +
        '<div class="actions">' + btn('Включить доступ', 'phone:enable', 'power', 'primary') + '</div>'
    page.innerHTML = '<div class="mobile-grid"><div class="card pad">' +
      section('DSH Mobile', tag(on ? 'Включён' : 'Выключен', on ? '' : 'bad')) +
      (error ? '<p class="error">' + esc(error) + '</p>' : '') + connection + '</div>' +
      '<div class="card pad"><h2>Подключение с телефона</h2><ol>' +
      '<li>Подключитесь к той же сети Wi-Fi, что и компьютер.</li>' +
      '<li>Откройте QR-код в этой панели. В приложении DSH Mobile нажмите <b>Scan to connect</b>.</li>' +
      '<li>Разрешите доступ к локальной сети и наведите камеру на код.</li></ol>' +
      hint('Работает, пока запущены проект и сервер панели. Вкладку можно закрыть. Облачный ретранслятор выключен.') + '</div></div>' +
      section('Привязанные устройства', btn('Обновить', 'refresh', 'refresh-cw'), error ? '' : devices.length) +
      '<div class="card pad">' + (error ? 'Список пока недоступен.' : devices.length ?
        devices.map(d => '<div class="row"><strong class="grow">' + esc(d.name || 'Телефон') +
          '</strong><span class="muted">Последний вход · ' + esc(date(d.lastSeen)) + '</span></div>').join('') +
        (blocked ? '' : '<div class="actions">' + btn('Отозвать доступ у всех', 'phone:revoke', '', 'danger') + '</div>')
        : 'Пока нет привязанных телефонов.') + (state.pending ? hint('Действующих кодов для входа — ' + state.pending +
        '. Скрытый код можно использовать до истечения срока, если доступ включён.') : '') + '</div>' +
      (on && navigator.platform.startsWith('Win') ? hint('Если Windows блокирует соединение, см. «Если Windows блокирует телефон» в руководстве. Сценарий mobile-firewall.ps1 может разрешить только IP вашего телефона.') : '') +
      hint('Телефон получает управление диалогами и действиями агента в проекте. Выключение разрывает соединения, сохраняя привязки. Администрирование Docker остаётся на компьютере.')
  }
  async function click(op, el) {
    const { project, devices, port, listener } = current
    if (op === 'pair') {
      el.disabled = true
      try {
        const { qr, expiresAt } = await request('pair')
        if (!el.isConnected) return
        const n = dialog('Подключить телефон', hint('DSH Mobile → Scan to connect. Не отправляйте этот код другим людям.') +
          '<img class="mobile-qr" alt="Одноразовый код DSH Mobile">' +
          hint(listener.address + ':' + listener.port + ' · Код действует до ' + new Date(expiresAt).toLocaleTimeString('ru-RU')) +
          '<div class="actions">' + btn('Скрыть код', 'close') + btn('Проверить подключение', 'phone:done', '', 'primary') + '</div>')
        modal.querySelector('.mobile-qr').src = qr
        setTimeout(() => {
          if (isDialog(n)) { go('mobile'); notice('Срок действия кода истёк') }
        }, Math.max(0, expiresAt - Date.now()))
      } finally { el.disabled = false }
      return
    }
    if (op === 'done') return go('mobile')
    const address = page.querySelector('#phone-address')?.value
    if (op === 'enable' && !address) return notice('Выберите интерфейс компьютера')
    const [title, body] = {
      enable: ['Включить DSH Mobile', 'Открыть ' + address + ':' + port + ' для устройств из этой подсети? Привязанные телефоны смогут управлять агентом.'],
      disable: ['Выключить мобильный доступ', 'Все текущие подключения закроются. После включения телефоны смогут подключиться снова.'],
      revoke: ['Отозвать доступ у всех', 'Плагин заменит ключ проекта и удалит все привязки (' + devices.length + '). Каждому устройству понадобится новый QR-код. Доступ из сети будет выключен.'],
    }[op]
    confirmAction(title + ' · ' + project, body, async () => {
      await request(op, { address })
      close()
      go('mobile')
    }, op === 'revoke')
  }
  return { load, click }
}
