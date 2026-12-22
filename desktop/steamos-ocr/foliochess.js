(() => {
  const assets = new URL('.', document.currentScript.src).href
  let library
  let worker
  let idle

  function loadLibrary() {
    if (!library) library = new Promise((resolve, reject) => {
      const script = document.createElement('script')
      script.src = assets + 'tesseract.min.js'
      script.onload = () => resolve(window.Tesseract)
      script.onerror = () => {
        library = undefined
        script.remove()
        reject(new Error('Could not load the bundled OCR engine.'))
      }
      document.head.append(script)
    })
    return library
  }

  async function stopWorker() {
    const active = worker
    worker = undefined
    await active?.terminate()
  }

  function moveNumbers(words) {
    const move = /^(?:[KQRBN]?[a-h1-8]{0,2}x?[a-h][1-8]|[O0]-[O0])/
    return words.flatMap((word) => {
      const match = /^(\d{1,3})\.(?!\.)(.*)$/.exec(word.text)
      if (!match) return []
      const hasMove = match[2] ? move.test(match[2]) : words.some((next) =>
        next.x >= word.x + word.w && next.x - word.x < 0.08 &&
        Math.abs(next.y - word.y) < word.h * 0.65 && move.test(next.text))
      return hasMove ? [{ ...word, number: Number(match[1]) }] : []
    })
  }

  function hasScore(numbers) {
    return numbers.some((first) => {
      const follows = (next, steps) => next.number === first.number + steps &&
        Math.abs(next.x - first.x) < 0.022 &&
        next.y > first.y && next.y - first.y < steps * first.h * 3.5
      return numbers.some((next) => follows(next, 1)) && numbers.some((next) => follows(next, 2))
    })
  }

  window.folioChessOcr = {
    async recognize(png) {
      clearTimeout(idle)
      // The caller renders a PNG. Its dimensions convert OCR boxes to page fractions.
      const header = new DataView(png)
      const width = header.getUint32(16)
      const height = header.getUint32(20)
      const strip = height < 256
      try {
        const ocr = await loadLibrary()
        worker ??= await ocr.createWorker('eng', ocr.OEM.LSTM_ONLY, {
          workerPath: assets + 'worker.min.js',
          corePath: assets + 'core',
          langPath: assets + 'lang',
          workerBlobURL: false,
          cacheMethod: 'none',
        })
        async function read(mode) {
          const { data } = await worker.recognize(new Uint8Array(png), {
            tessedit_pageseg_mode: mode,
            tessedit_char_whitelist: strip ? ' 0123456789abcdefghKQRBNOPxIl.-+#!?=…' : '',
          }, { blocks: true, text: false })
          return (data.blocks ?? []).flatMap((block) => block.paragraphs.flatMap((paragraph) =>
            paragraph.lines.flatMap((line) => line.words.map(({ text, bbox }) => ({
              text: text.trim(), x: bbox.x0 / width, y: bbox.y0 / height,
              w: (bbox.x1 - bbox.x0) / width, h: (bbox.y1 - bbox.y0) / height,
            }))))).filter((word) => word.text && word.w > 0 && word.h > 0)
        }
        let words = await read(strip ? ocr.PSM.SINGLE_LINE : ocr.PSM.AUTO)
        if (!strip) {
          const numbers = moveNumbers(words)
          // A nearby diagram can cause automatic segmentation to skip most of a score.
          if (numbers.length && !hasScore(numbers)) {
            const alternate = await read(ocr.PSM.SINGLE_COLUMN)
            if (hasScore(moveNumbers(alternate))) words = alternate
          }
        }
        idle = setTimeout(() => void stopWorker(), 30000)
        return words
      } catch (error) {
        await stopWorker()
        throw error
      }
    },
  }
})()
