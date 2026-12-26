"""Build the guide and bilingual illustrated isolation manuals. See BUILD.md."""
import base64
import subprocess
import html
import json
from pathlib import Path
import re
from urllib.parse import unquote

from markdown_it import MarkdownIt
from screenshots import embed_screenshots


ROOT = Path(__file__).resolve().parents[1]
md = MarkdownIt("commonmark", {"html": False}).enable("table")
limits = json.loads((ROOT / "limits.json").read_text(encoding="utf-8-sig"))
rows = []
for group, settings in limits.items():
    rows.extend([f"### {group}", "", "| Параметр | Значение | Как действует |", "| --- | --- | --- |"])
    for key, setting in settings.items():
        desc = setting["description"].replace("|", r"\|")
        rows.append(f"| `{key}` | {setting['value']} | {desc} |")
    rows.append("")
source = (ROOT / "GUIDE.ru.md").read_text(encoding="utf-8")
translation = (ROOT / "docs" / "System-Prompt.ru.md").read_text(encoding="utf-8")
source = source.replace("<!-- prompt -->", "### Русский перевод системной инструкции\n\n" + translation)
page = """<!doctype html>
<html lang="@@LANG@@"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Harness Sandbox · @@TITLE@@</title>
<style>
*{box-sizing:border-box}
html{scroll-padding-top:22px}
body{margin:0;color:#1c303a;background:#fcfcf9;font:16px/1.6 "Segoe UI",Arial,sans-serif}
.layout{max-width:1260px;margin:auto;display:grid;grid-template-columns:265px minmax(0,1fr)}
aside{position:sticky;top:0;height:100vh;overflow:auto;padding:40px 22px 40px 24px;border-right:1px solid #d5e0df}
main{padding:42px clamp(28px,5vw,82px) 90px;min-width:0}
a{color:#006961;text-underline-offset:3px}
a:hover,a:focus{color:#a34715}
nav{counter-reset:section;margin:20px 0}
nav a{display:flex;align-items:baseline;gap:12px;padding:8px 0;text-decoration:none;font-size:14px;line-height:1.35;color:#294a55}
nav a:before{counter-increment:section;content:counter(section,decimal-leading-zero);font:12px Consolas,monospace;color:#59817e}
.brand{font-size:19px;color:#143841;text-decoration:none;font-weight:700;letter-spacing:-.4px}
.label{font-weight:600;letter-spacing:1.6px;font-size:12px;text-transform:uppercase;color:#006961}
.note{font-size:13px;border-top:1px solid #d5e0df;padding-top:16px;color:#506874}
h1,h2,h3{line-height:1.16;color:#143841;text-wrap:balance}
h1{font-size:clamp(34px,4vw,48px);letter-spacing:-1.6px;margin:12px 0 24px;max-width:680px}
h1+p{font-size:18px;color:#395360}
h2{font-size:28px;letter-spacing:-.65px;border-top:1px solid #c9d8d8;padding-top:30px;margin:50px 0 20px}
h2:target,h3:target{color:#006961}
h3{font-size:21px;margin:30px 0 12px}
ol{padding-left:24px}li{padding-left:6px;margin:10px 0}li::marker{font-weight:bold;color:#006961}
code{font: .91em/1.5 Consolas,monospace;overflow-wrap:anywhere;background:#e8efeb;padding:2px 4px;border-radius:4px}
pre{background:#102e36;color:#e3f7ef;padding:22px 24px;border-radius:9px;overflow:auto;line-height:1.4}
pre code{font-size:14px;background:none;padding:0;overflow-wrap:normal}
blockquote{background:#e8f4ef;border-left:4px solid #138170;margin:16px 0;padding:16px 22px}
blockquote p{margin:0}
.table{overflow:auto;margin:22px 0;border:1px solid #cedcdb;border-radius:8px}
table{width:100%;border-collapse:collapse;font-size:15px;line-height:1.5}
th,td{text-align:left;vertical-align:top;padding:12px 14px;min-width:96px}
th{color:#15494a;background:#e4eeeb;font-size:14px}
td{border-top:1px solid #dde6e4}
tr:nth-child(even){background:#f4f7f5}
td:first-child{font-weight:600}
@media(max-width:850px){.layout{display:block}aside{height:auto;position:static;border-right:0;border-bottom:1px solid #d5e0df;padding:20px}
main{padding:24px 20px 60px}nav{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:0 12px;margin:12px 0 0}.note{display:none}nav a{font-size:13px}}
@media print{body{font-size:10pt;background:white}.layout{display:block}aside,.label{display:none}main{padding:0}
h2,h3{break-after:avoid;margin:20px 0 10px;padding-top:10px}h1{font-size:26pt}h2{font-size:17pt}h3{font-size:13pt}
tr,pre,blockquote{break-inside:avoid}pre,pre code{color:black;background:#eee;white-space:pre-wrap;overflow-wrap:anywhere;font-size:9pt}
.table{overflow:visible}th,td{font-size:9pt;padding:6px}a{color:inherit}}
figure{margin:28px 0;border:1px solid #c9dcd7;border-radius:12px;background:white;overflow:hidden;break-inside:avoid}
figcaption,dialog header,dialog footer,.controls{display:flex;gap:12px;align-items:center;justify-content:space-between}
figcaption,dialog header,dialog footer{background:#edf5f2;color:#144941;font-weight:600;padding:12px 18px;font-size:15px}
figure img{display:block;margin:20px auto;max-height:830px;object-fit:contain}
button{color:#fff;background:#006961;border:0;border-radius:6px;cursor:pointer;padding:9px 13px;font:600 14px "Segoe UI",Arial,sans-serif;white-space:nowrap}
button:hover{background:#114b47}button:focus-visible{outline:3px solid #cc7d20;outline-offset:3px}button:disabled{opacity:.6}
dialog{border:none;border-radius:14px;padding:0;width:min(1240px,96vw);height:94vh;height:94dvh;color:#173b39}
dialog[open]{display:flex;flex-direction:column}dialog::backdrop{background:rgba(9,34,41,.75)}
.stage{flex:1;overflow:auto;display:flex;min-height:0;padding:16px}
.stage img{margin:auto;flex-shrink:0;align-self:flex-start}dialog footer{justify-content:flex-start;flex-wrap:wrap;font-size:13px;font-weight:400}
dialog small{margin-left:auto;font-size:12px}.controls{gap:4px}.controls button{font-size:16px;min-width:40px}
body:has(dialog[open]){overflow:hidden}
@media(max-width:600px){figcaption,dialog header,dialog footer{padding:10px;font-size:13px;gap:8px}button{padding:8px;font-size:13px}dialog small{margin-left:0}figure img{margin:12px auto}}
@media print{dialog,dialog[open],button{display:none}figure img{max-height:155mm}}
</style>
</head>
<body id="top"><div class="layout">
<aside><a class="brand" href="#top">Harness Sandbox</a>
<nav aria-label="@@TOC@@">@@NAV@@</nav>
<p class="note">@@NOTE@@</p>
</aside>
<main><div class="label">Windows &nbsp; / &nbsp; Docker Desktop &nbsp; / &nbsp; WSL 2</div>
@@MAIN@@</main></div>@@VIEWER@@</body></html>
"""

DOCS = ROOT / "docs"
CDN = "https://cdn.jsdelivr.net/npm/mermaid@13.0.0/dist/mermaid.min.js"
CONFIG = {
    "startOnLoad": False, "securityLevel": "strict", "theme": "base",
    "themeVariables": {
        "primaryColor": "#dcf5ed", "primaryTextColor": "#16343b",
        "primaryBorderColor": "#188375", "lineColor": "#406d76",
        "fontFamily": "Arial", "fontSize": "16px",
        "actorBkg": "#dcf5ed", "actorBorder": "#167662", "actorTextColor": "#123a35",
        "signalColor": "#28585b", "signalTextColor": "#16343b"
    },
    "output": {"cssVariables": False},
    "flowchart": {"htmlLabels": False, "rankSpacing": 30, "nodeSpacing": 24}
}


def diagrams_for(tokens, lang, titles):
    sources = [t.content for t in tokens if t.type == "fence" and t.info == "mermaid"]
    if len(sources) != len(titles):
        raise ValueError("Check diagram captions")
    payload = json.dumps({"config": CONFIG, "diagrams": sources})
    result = subprocess.run(["node", str(DOCS / "diagrams.cjs")], input=payload,
                            stdout=subprocess.PIPE, encoding="utf-8", check=True)
    svgs = json.loads(result.stdout)
    ru = lang == "ru"
    buttons = "Увеличить" if ru else "Enlarge"
    figures = []
    for i, (title, svg) in enumerate(zip(titles, svgs, strict=True), 1):
        size = re.search(r'viewBox="([^"]+)"', svg).group(1).split()[-2:]
        uri = "data:image/svg+xml;base64," + base64.b64encode(svg.encode()).decode()
        figures.append(
            f'<figure><figcaption><span>{i:02} · {title}</span>'
            f'<button type="button" aria-label="{buttons} · {title}">{buttons} ↗</button></figcaption>'
            f'<img src="{uri}" data-size="{" ".join(size)}" alt="{title}" '
            f'style="width:min(100%,{round(float(size[0]) * 1.15)}px)"></figure>'
        )
    data = json.dumps({"config": CONFIG, "sources": sources, "url": CDN}).replace("<", r"\u003c")
    zoom = "Масштаб" if ru else "Zoom"
    redraw = "Перерисовать через CDN" if ru else "Redraw via CDN"
    close = "Закрыть" if ru else "Close"
    help_text = ("Сеть нужна только для перерисовки через jsDelivr." if ru
                 else "Only redrawing via jsDelivr needs a network connection.")
    viewer = f"""
    <dialog id="viewer" aria-labelledby="caption">
      <header><strong id="caption"></strong><button data-close>{close} ×</button></header>
      <div class="stage"><img alt=""></div>
      <footer>
        <div class="controls"><button data-step="-0.25" aria-label="{zoom} −">−</button>
        <button data-step="0" data-fit title="{zoom}">100</button>
        <button data-step="0.25" aria-label="{zoom} +">+</button></div>
        <button data-cdn>{redraw}</button><span role="status"></span>
        <small>{help_text}</small>
      </footer>
    </dialog>
    <script type="application/json" id="diagram-data">{data}</script>
    <script>{(DOCS / 'reader.js').read_text(encoding='utf-8')}</script>"""
    return iter(figures), viewer


def render(markdown, output, lang, titles=None):
    tokens = md.parse(markdown)
    title = next(tokens[i + 1].content for i, t in enumerate(tokens) if t.tag == "h1")
    viewer = ""
    if titles:
        figures, viewer = diagrams_for(tokens, lang, titles)
    links, headings, nav = [], set(), []
    for i, token in enumerate(tokens):
        if token.type == "fence" and token.info == "mermaid":
            token.type = "html_block"
            token.content = next(figures)
        if token.type == "heading_open":
            name = tokens[i + 1].content
            slug = re.sub(r"[^\w]+", "-", name.lower()).strip("-")
            if slug in headings:
                raise ValueError(f"Duplicate heading: {slug}")
            headings.add(slug)
            token.attrSet("id", slug)
            if token.tag == "h2":
                caption = re.sub(r"^\d+\. ", "", name)
                nav.append(f'<a href="#{slug}">{html.escape(caption)}</a>')
        for part in token.children or []:
            if part.type != "link_open":
                continue
            href = unquote(part.attrGet("href"))
            links.append(href)
            if href.endswith(("Isolation.ru.md", "Isolation.en.md")):
                part.attrSet("href", href[:-3] + ".html")
            elif href == "docs/Excel.ru.md":
                part.attrSet("href", "Excel.html")
            elif href == "../GUIDE.ru.md":
                part.attrSet("href", "../Guide.html")
    for href in links:
        if href.startswith("#"):
            if href[1:] not in headings:
                raise ValueError(f"Invalid target: {href}")
        elif not href.startswith("https://") and href not in {"Roadmap.html", "Guide.html", "Isolation.ru.html", "Isolation.en.html"} and not (output.parent / href.split("#", 1)[0]).is_file():
            raise ValueError(f"Unresolved link: {href}")

    content = md.renderer.render(tokens, md.options, {})
    content = content.replace(f'<a href="{output.name}">', '<a href="#top">')
    if output.name == "Guide.html":
        content = re.sub(r"</h1>\s*<p>.*?</p>", "</h1>", content, count=1)
    content = content.replace("<table>", '<div class="table"><table>').replace("</table>", "</table></div>")
    note = "Для поиска по руководству нажмите Ctrl + F." if lang == "ru" else "Press Ctrl + F to search this guide."
    if titles:
        note += (" Схемы встроены в файл. Нажмите «Увеличить» для просмотра." if lang == "ru"
                 else "Diagrams are embedded. Select Enlarge to explore them.")
    html_page = (page.replace("@@LANG@@", lang).replace("@@TITLE@@", html.escape(title))
                 .replace("@@TOC@@", "Содержание" if lang == "ru" else "Contents").replace("@@NOTE@@", note)
                 .replace("@@NAV@@", "\n".join(nav)).replace("@@MAIN@@", content).replace("@@VIEWER@@", viewer))
    if output.name == "Guide.html":
        html_page = embed_screenshots(html_page)
    output.write_text(html_page, encoding="utf-8", newline="\n")
    print(f"{output.name} - {len(nav)} sections - {len(links)} links - {len(titles or [])} diagrams")


captions = {
    "ru": ["Два тома для одного обработчика", "Путь от браузера к инструментам",
           "Вызов jq через envtool", "Проверка назначения на шлюзе", "DSH Mobile в домашней сети"],
    "en": ["Two volumes per worker", "From browser to tools",
           "Calling jq through envtool", "Gateway destination checks", "DSH Mobile on the LAN"],
}
for language, labels in captions.items():
    text = (DOCS / f"Isolation.{language}.md").read_text(encoding="utf-8")
    render(text, DOCS / f"Isolation.{language}.html", language, labels)
guide_titles = re.findall(r"^\s*accTitle:\s*(.+)$", source, re.MULTILINE)
render(source.replace("<!-- limits -->", "\n".join(rows)), ROOT / "Guide.html", "ru", guide_titles)
render((DOCS / "Excel.ru.md").read_text(encoding="utf-8"), ROOT / "Excel.html", "ru")

# ROADMAP.md remains the editable source. Filters work offline, even via file://.
items = md.parse((ROOT / "ROADMAP.md").read_text(encoding="utf-8"))
sections = ['<a href="Guide.html">← Руководство</a>', '<a href="ROADMAP.md">Исходный Markdown</a>']
for index, token in enumerate(items):
    if token.type == "heading_open" and token.tag == "h2":
        identifier = "section-" + str(len(sections))
        token.attrSet("id", identifier)
        sections.append(f'<a href="#{identifier}">{html.escape(items[index+1].content)}</a>')
body = md.renderer.render(items, md.options, {})
body = body.replace("<table>", '<div class="table"><table>').replace("</table>", "</table></div>")
filters = """
<div class="filters"><input type="search" placeholder="Поиск по коду или тексту" aria-label="Поиск">
<select aria-label="Статус"><option value="">Все статусы</option></select>
<output aria-live="polite"></output></div>
"""
body = body.replace("<h2 ", filters + "<h2 ", 1)
extras = """
<style>
.filters{display:flex;gap:12px;flex-wrap:wrap;align-items:center;position:sticky;top:0;background:#fcfcf9;padding:14px 0}
input,select{font:inherit;padding:8px 12px;border:1px solid #9db6b4;border-radius:6px;color:#143841;background:white}
input{flex:1;min-width:200px}output{color:#006961;font-weight:600}html{scroll-padding-top:95px}
td:nth-child(2){color:#43586b}tr.done td:nth-child(2){font-weight:600;color:#00705c}
td:nth-child(n+3){min-width:205px}td:first-child{white-space:nowrap}h1{max-width:none}
@media print{.filters{display:none}}@media(max-width:600px){html{scroll-padding-top:155px}}
</style>
<script>
const input=document.querySelector('input'), select=document.querySelector('select')
const rows=[...document.querySelectorAll('tbody tr')]
const statusOf=r=>r.cells[1].textContent.trim()
for(const st of new Set(rows.map(statusOf))) select.add(new Option(st,st))
function update(){
  let count=0
  for(const row of rows){
    row.classList.toggle('done',statusOf(row)==='Готово')
    row.hidden=(select.value && statusOf(row)!==select.value)||!row.textContent.toLowerCase().includes(input.value.trim().toLowerCase())
    if(!row.hidden) count++
  }
  for(const table of document.querySelectorAll('.table')){
    const empty=!table.querySelector('tbody tr:not([hidden])')
    table.hidden=table.previousElementSibling.hidden=empty
  }
  document.querySelector('output').textContent=count+' из '+rows.length
}
input.oninput=select.onchange=update
update()
</script>
"""
roadmap = page.replace("@@LANG@@", "ru").replace("@@VIEWER@@", "").replace("@@TOC@@", "Темы").replace("@@TITLE@@", "Задачи и решения").replace("@@NAV@@", "\n".join(sections)).replace("@@MAIN@@", body + extras)
roadmap = re.sub(r'<p class="note">.*?</p>', '<p class="note">Правки сохраняйте в ROADMAP.md. Обновить HTML можно командой python docs/render.py.</p>', roadmap)
(ROOT / "Roadmap.html").write_text(roadmap, encoding="utf-8", newline="\n")
print("Roadmap.html -", len(sections)-2, "sections")
