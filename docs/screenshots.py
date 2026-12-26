"""Embed the guide's real panel screenshots for offline reading and printing."""
import base64
import html
from pathlib import Path
import re
import struct

HERE = Path(__file__).resolve().parent
IMAGE = re.compile(r'<p><img src="docs/screenshots/([a-z-]+)\.png" alt="([^"]+)"\s*/?></p>')


def embed_screenshots(page):
    def card(match):
        name, caption = match.groups()
        data = (HERE / 'screenshots' / (name + '.png')).read_bytes()
        if data[:8] != b'\x89PNG\r\n\x1a\n':
            raise ValueError(f'Invalid screenshot: {name}')
        width, height = struct.unpack('>II', data[16:24])
        src = base64.b64encode(data).decode('ascii')
        label = html.escape(html.unescape(caption), quote=True)
        return (
            f'<div class="guide-shot" role="figure" aria-labelledby="shot-{name}" style="max-width:{width + 2}px">\n'
            f'<button type="button" class="shot-open" aria-label="Увеличить · {label}" aria-haspopup="dialog">'
            f'<img src="data:image/png;base64,{src}" width="{width}" height="{height}" alt="{label}"></button>\n'
            f'<div id="shot-{name}" class="shot-caption"><span>{label}</span>'
            '<button type="button" aria-haspopup="dialog">Увеличить ↗</button></div></div>'
        )

    page, count = IMAGE.subn(card, page)
    if not count or 'src="docs/screenshots/' in page:
        raise ValueError('Screenshots must be standalone Markdown images with a caption')
    viewer = (HERE / 'screenshots.html').read_text(encoding='utf-8')
    css, body = viewer.split('<!-- viewer -->')
    return page.replace('</head>', css + '</head>', 1).replace('</body>', body + '</body>', 1)
