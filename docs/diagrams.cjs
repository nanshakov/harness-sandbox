// Build the offline SVGs with the same pinned browser bundle as the reader.
const fs = require('node:fs')
const path = require('node:path')
const bundle = path.resolve(__dirname, '../.local/mermaid.min.js')
if (!fs.existsSync(bundle)) throw Error('Missing local Mermaid build dependency. See docs/BUILD.md.')
require(bundle)
const { config, diagrams } = JSON.parse(fs.readFileSync(0, 'utf8'))
async function render() {
  mermaid.initialize(config)
  const output = []
  for (const [i, source] of diagrams.entries()) {
    const { svg } = await mermaid.render('hs' + i, source)
    if (!svg.includes('data-mermaid-version="13.0.0"') || !svg.includes('viewBox=')) {
      throw Error('Expected a Mermaid 13.0.0 SVG with a viewBox')
    }
    output.push(svg)
  }
  process.stdout.write(JSON.stringify(output))
}
render().catch(error => { console.error(error.message); process.exitCode = 1 })
