"""Build the offline guide from GUIDE.ru.md. Requires markdown-it-py."""
import html
import json
from pathlib import Path
import re
from urllib.parse import unquote

from markdown_it import MarkdownIt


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
tokens = md.parse(source.replace("<!-- limits -->", "\n".join(rows)))
links = []
headings = set()
nav = []
for i, token in enumerate(tokens):
    if token.type == "heading_open":
        name = tokens[i + 1].content
        slug = re.sub(r"[^\w]+", "-", name.lower()).strip("-")
        if slug in headings:
            raise ValueError(f"Duplicate heading: {slug}")
        headings.add(slug)
        token.attrSet("id", slug)
        if token.tag == "h2":
            nav.append(f'<a href="#{slug}">{html.escape(name)}</a>')
    for part in token.children or []:
        if part.type == "link_open":
            links.append(unquote(part.attrGet("href")))
for href in links:
    if href.startswith("#"):
        if href[1:] not in headings:
            raise ValueError(f"Invalid target: {href}")
    elif not href.startswith("https://") and href != "Guide.html" and not (ROOT / href).is_file():
        raise ValueError(f"Unresolved link: {href}")

content = md.renderer.render(tokens, md.options, {})
# The sidebar replaces the README's inline navigation.
content = re.sub(r"</h1>\s*<p>.*?</p>", "</h1>", content, count=1)
content = content.replace("<table>", '<div class="table"><table>').replace("</table>", "</table></div>")
page = """<!doctype html>
<html lang="ru"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>DeepSeek Harness · Окружения, изоляция и лимиты</title>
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
</style>
</head>
<body id="top"><div class="layout">
<aside><a class="brand" href="#top">DeepSeek Harness</a>
<nav aria-label="Содержание">@@NAV@@</nav>
<p class="note">Откройте <b>Start.bat</b> и выберите проект. Для поиска по руководству нажмите <b>Ctrl + F</b>.</p>
</aside>
<main><div class="label">Windows &nbsp; / &nbsp; Docker Desktop &nbsp; / &nbsp; WSL 2</div>
@@MAIN@@</main></div></body></html>
"""
(ROOT / "Guide.html").write_text(
    page.replace("@@NAV@@", "\n".join(nav)).replace("@@MAIN@@", content), encoding="utf-8"
)
print(f"Guide.html - {len(nav)} sections - {len(links)} links")
