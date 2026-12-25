// The file itself, including zoom, works offline. Only the CDN button initiates a request.
(() => {
  const { config, sources, url } = JSON.parse(document.getElementById('diagram-data').textContent)
  const dialog = document.querySelector('#viewer')
  const stage = dialog.querySelector('.stage')
  const img = stage.querySelector('img')
  const state = dialog.querySelector('[role=status]')
  const cloud = dialog.querySelector('[data-cdn]')
  const ru = document.documentElement.lang === 'ru'
  const local = ru ? 'Встроенная схема' : 'Embedded diagram'
  const error = ru ? 'CDN недоступен. Оставлена встроенная схема.' : 'CDN unavailable. Using the embedded diagram.'
  let scale = 1, index, frame, timeout
  function resize(delta) {
    scale = delta === 0 ? 1 : Math.max(0.5, Math.min(5, scale + delta))
    const [w,h] = img.dataset.size.split(' ').map(Number)
    const fit = Math.min((stage.clientWidth - 32) / w, (stage.clientHeight - 32) / h)
    img.style.width = Math.round(fit * scale * w) + 'px'
    dialog.querySelector('[data-fit]').textContent = Math.round(scale * 100) + '%'
  }
  function finish(msg) {
    clearTimeout(timeout)
    frame?.remove()
    frame = undefined
    state.textContent = msg
    cloud.disabled = false
  }
  document.querySelectorAll('figure button').forEach((btn, i) => {
    btn.addEventListener('click', () => {
      index = i
      const original = btn.closest('figure').querySelector('img')
      img.src = original.src
      img.alt = original.alt
      img.dataset.size = original.dataset.size
      dialog.querySelector('strong').textContent = original.alt
      state.textContent = local
      dialog.showModal()
      resize(0)
    })
  })
  dialog.querySelector('[data-close]').onclick = () => dialog.close()
  dialog.onclose = () => finish(local)
  dialog.addEventListener('click', e => {
    if (e.target.hasAttribute('data-step')) resize(Number(e.target.dataset.step))
  })
  window.addEventListener('resize', () => { if (dialog.open) resize(0) })
  // No same-origin access. The frame receives one public diagram as text.
  // Render the returned SVG only as an image, never as parent document markup.
  cloud.onclick = () => {
    cloud.disabled = true
    state.textContent = ru ? 'Загрузка Mermaid…' : 'Loading Mermaid…'
    frame = document.createElement('iframe')
    frame.sandbox = 'allow-scripts'
    frame.hidden = true
    const render = async () => {
      try {
        const { source, config } = await new Promise(resolve => {
          window.onmessage = e => { if (e.source === parent) resolve(e.data) }
          parent.postMessage('ready', '*')
        })
        mermaid.initialize(config)
        const { svg } = await mermaid.render('remote', source)
        parent.postMessage({svg}, '*')
      } catch { parent.postMessage('failed', '*') }
    }
    frame.srcdoc = '<meta name="referrer" content="no-referrer"><script src="' + url + '"><\/script><script>(' + render.toString() + ')()<\/script>'
    timeout = setTimeout(() => finish(error), 20000)
    document.body.append(frame)
  }
  window.addEventListener('message', e => {
    if (!frame || e.source !== frame.contentWindow) return
    if (e.data === 'ready') frame.contentWindow.postMessage({source:sources[index], config}, '*')
    else if (typeof e.data?.svg === 'string' && e.data.svg.startsWith('<svg ')) {
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(e.data.svg)
      finish('Mermaid 13.0.0 · CDN')
    } else finish(error)
  })
})()
