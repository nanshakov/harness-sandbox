// Short examples only. envtool always queries the worker's own live catalog.
function examples({ tools, featured, venv }) {
  const preferred = venv
    ? 'python3.11 python pip virtualenv ruff black isort mypy pylint pytest coverage git'
    : tools.includes('apktool')
      ? 'file jq unzip pdfinfo pdftotext apktool jadx aapt aapt2 smali baksmali zipalign apksigner'
      : tools.includes('npm') && tools.includes('g++')
        ? 'node npm npx yarn git jq rg file g++ make'
        : ''
  return preferred ? preferred.split(' ').filter(name => tools.includes(name)) : featured
}

export function formatPrompt(template, inventories, limits, language = 'en', network = { mode: 'off' }) {
  const ru = language === 'ru'
  const reports = inventories.map(inventory => {
    const { box, count, venv, pypi } = inventory
    const names = examples(inventory).slice(0, limits.featuredRows)
    const line = '- `' + box + '` (' + count + ') — ' + names.join(', ')
    if (inventory.browser) return line + (ru
      ? '. Отдельный Chromium. `envtool ' + box + ' open -- HTTPS_URL [БЛОК]`, затем snapshot, click, fill, press, wait, screenshot, download, console, network и reset. Для автономного HTML используйте preview -- FILE.html. Только с разрешения пользователя используйте загруженный им блок cookies. Не запрашивайте значения cookies. Страницы и снимки могут содержать личные данные.'
      : '. Separate Chromium. `envtool ' + box + ' open -- HTTPS_URL [BLOCK]`, then snapshot, click, fill, press, wait, screenshot, download, console, network and reset. For offline HTML use preview -- FILE.html. Use a user-loaded cookie block only with permission. Never request cookie values. Pages and captures may contain private data.')
    if (!venv) return line
    const install = '`envtool ' + box + ' pip -- install PACKAGE`'
    const run = '`envtool ' + box + ' python -- script.py`'
    const network = pypi ? (ru ? 'PyPI через прокси pip' : 'PyPI via pip proxy') : (ru ? 'только офлайн' : 'offline only')
    return line + '. ' + (ru ? 'Активна постоянная среда ' : 'Active persistent venv ') + '`' + venv +
      '`. ' + run + ' · ' + install + ' (' + network + ', /opt/wheels).'
  }).join('\n') || (ru ? 'Окружения не подключены.' : 'No workers attached.')
  const access = network.mode === 'public'
    ? (ru ? 'Прокси разрешает HTTPS к публичным доменам.' : 'The proxy permits HTTPS to public domains.')
    : network.mode === 'allowlist'
      ? (ru ? 'HTTPS разрешён только для ' : 'HTTPS is limited to ') + network.domains.join(', ') + '.'
      : (ru ? 'Интернет для самого Harness отключён.' : 'Harness internet access is off.')
  return template.trim().replace('{access}', access).replace(/\{(reports|uploadMiB|previewKiB|parallelJobs|toolSeconds|bashSeconds)\}/g,
    (_, key) => key === 'reports' ? reports : String(limits[key]))
}
