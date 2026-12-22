const { spawn } = require('node:child_process')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const { createInterface } = require('node:readline')

function setupNativeOcr(ipcMain, reader, origin) {
  if (process.platform !== 'win32') return
  const sender = reader.webContents
  const script = Buffer.from(readFileSync(path.join(__dirname, 'windows-ocr.ps1'), 'utf8'), 'utf16le').toString('base64')
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  let worker = null
  let pending = null
  let idle

  function stop(error) {
    clearTimeout(idle)
    if (worker) {
      worker.kill()
      worker = null
    }
    if (pending) {
      clearTimeout(pending.timer)
      pending.reject(new Error(error))
      pending = null
    }
  }

  function startWorker() {
    const child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', script], {
      stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true,
    })
    worker = child
    const failed = () => {
      if (worker === child) stop('The Windows OCR engine could not finish this page.')
    }
    child.on('error', failed)
    child.on('exit', failed)
    child.stdin.on('error', failed)
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (worker !== child || !pending) return
      const { resolve, reject, timer } = pending
      clearTimeout(timer)
      pending = null
      idle = setTimeout(() => stop(), 15000)
      try {
        const reply = JSON.parse(line)
        if (typeof reply.error === 'string') reject(new Error(reply.error))
        else if (Array.isArray(reply.words)) resolve(reply.words)
        else reject(new Error('The Windows OCR engine returned an invalid response.'))
      } catch (error) {
        reject(error)
      }
    })
  }

  ipcMain.handle('pdf:ocr', (event, bytes) => {
    if (event.sender !== sender || event.senderFrame !== sender.mainFrame || !event.senderFrame?.url.startsWith(`${origin}/`)) {
      throw new Error('OCR requires a FolioChess book page.')
    }
    if (!(bytes instanceof ArrayBuffer) || bytes.byteLength < 24 || bytes.byteLength > 16 * 1024 * 1024) {
      throw new Error('Invalid page image for OCR.')
    }
    const png = Buffer.from(bytes)
    if (png.readBigUInt64BE() !== 0x89504e470d0a1a0an || png.readUInt32BE(16) > 3600 || png.readUInt32BE(20) > 3600) {
      throw new Error('Invalid page image for OCR.')
    }
    if (pending) throw new Error('A PDF page is already being processed.')
    clearTimeout(idle)
    if (!worker) startWorker()
    return new Promise((resolve, reject) => {
      pending = { resolve, reject, timer: setTimeout(() => stop('Windows OCR timed out on this page.'), 45000) }
      worker.stdin.write(png.toString('base64') + '\n')
    })
  })
  sender.on('render-process-gone', () => stop('The PDF reader closed.'))
  sender.on('destroyed', () => stop('The PDF reader closed.'))
}

module.exports = { setupNativeOcr }
