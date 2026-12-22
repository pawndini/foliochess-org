const fs = require('node:fs')
const path = require('node:path')

const site = path.resolve(process.argv[2])
const assets = path.join(site, 'vendor', 'ocr')
const index = path.join(site, 'index.html')
const tag = '<script src="/vendor/ocr/foliochess.js"></script>'
const html = fs.readFileSync(index, 'utf8')
if (!html.includes('</head>')) throw new Error('Expected the built FolioChess index.html')

function copy(from, to) {
  const dest = path.join(assets, to)
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.copyFileSync(path.join(__dirname, from), dest)
}

copy('foliochess.js', 'foliochess.js')
for (const file of ['tesseract.min.js', 'worker.min.js']) copy(`node_modules/tesseract.js/dist/${file}`, file)
for (const variant of ['lstm', 'simd-lstm', 'relaxedsimd-lstm']) {
  for (const suffix of ['.wasm', '.wasm.js']) {
    const file = `tesseract-core-${variant}${suffix}`
    copy(`node_modules/tesseract.js-core/${file}`, `core/${file}`)
  }
}
copy('node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz', 'lang/eng.traineddata.gz')
copy('node_modules/tesseract.js/LICENSE.md', 'LICENSE-TESSERACT-JS.md')
copy('node_modules/tesseract.js-core/LICENSE', 'LICENSE-TESSERACT-CORE')
copy('node_modules/@tesseract.js-data/eng/README.md', 'LANGUAGE-DATA.md')
if (!html.includes(tag)) fs.writeFileSync(index, html.replace('</head>', `  ${tag}\n  </head>`))
