# Building the illustrated guides

Read [Isolation.ru.html](Isolation.ru.html), [Isolation.en.html](Isolation.en.html) or [Guide.html](../Guide.html) directly in a browser. A local checkout gives you the linked source files too. The diagrams, navigation and zoom controls work offline. The **Redraw via CDN** button downloads the pinned Mermaid browser bundle from jsDelivr in a sandboxed frame. The frame receives only the selected diagram definition and its drawing settings.

## Rebuild

From the repository root, use Python 3.10 or later, Node.js 22.20 or later and [Mermaid](https://mermaid.js.org/config/usage.html) 13.0.0. The build executes the local JavaScript bundle with Node.js. Obtain it from a trusted source. The example uses the same pinned CDN release as the optional viewer.

```powershell
python -m pip install markdown-it-py
New-Item -ItemType Directory -Force -Path .local | Out-Null
Invoke-WebRequest -Uri 'https://cdn.jsdelivr.net/npm/mermaid@13.0.0/dist/mermaid.min.js' -OutFile .local/mermaid.min.js
python docs/render.py
```

The build reads [GUIDE.ru.md](../GUIDE.ru.md), [Isolation.ru.md](Isolation.ru.md), [Isolation.en.md](Isolation.en.md), [Excel and Calc](Excel.ru.md), the prompt translation, limits and [ROADMAP.md](../ROADMAP.md). The same command builds the filterable [roadmap](../Roadmap.html) for offline use. It needs no Docker engine, model or credentials. Subsequent builds work offline with the dependencies installed. Keep the bundle in the ignored `.local` directory.

Edit the Mermaid fences in Markdown. Keep the isolation captions in [render.py](render.py) in diagram order. Use accTitle and accDescr in GUIDE.ru.md. The build also renders [Excel.html](../Excel.html). [diagrams.cjs](diagrams.cjs) renders the embedded images. [reader.js](reader.js) runs the viewer. Rebuild and commit the updated HTML along with the sources. Test both languages with the network disabled before trying the CDN button.

## Interface screenshots

Use the running panel with a disposable project and synthetic data. Capture only the relevant controls. Exclude credentials, local network addresses, QR codes, private paths and chat data. Store PNGs under `docs/screenshots/`. Add a separate Markdown paragraph such as `![Caption](docs/screenshots/overview.png)` to `GUIDE.ru.md`. Use lowercase ASCII names with hyphens and one occurrence per file. The renderer embeds the images and viewer in Guide.html. Check zoom, Escape and printing offline. The HTML file can be distributed on its own.
