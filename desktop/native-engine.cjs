const { spawn } = require('node:child_process')
const { dialog, ipcMain } = require('electron')
const { accessSync, closeSync, constants, openSync, readSync, readFileSync, statSync, writeFileSync, renameSync } = require('node:fs')
const path = require('node:path')
const { createInterface } = require('node:readline')

const windows = process.platform === 'win32'
const isEnginePath = file => typeof file === 'string' && path.isAbsolute(file) && (!windows || /\.exe$/i.test(file))

function checkLinuxEngine(file) {
  const header = Buffer.alloc(2)
  try {
    if (!statSync(file).isFile()) throw new Error('Expected a regular file')
    const fd = openSync(file, 'r')
    try {
      readSync(fd, header, 0, header.length, 0)
    } finally {
      closeSync(fd)
    }
  } catch {
    throw new Error('Could not read the selected Linux engine file.')
  }
  if (header.toString('ascii') === 'MZ') {
    throw new Error('This is a Windows executable. Choose a Linux x86-64 build of the engine for SteamOS.')
  }
  try {
    accessSync(file, constants.X_OK)
  } catch {
    throw new Error('Choose a Linux engine file that has permission to run.')
  }
}

function launch(file) {
  const child = spawn(file, [], {
    cwd: path.dirname(file),
    shell: false,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  child.stdin.on('error', () => {})
  return child
}

function probe(file) {
  return new Promise((resolve, reject) => {
    const child = launch(file)
    const lines = createInterface({ input: child.stdout })
    let name = path.basename(file, windows ? path.extname(file) : '')
    let speaksUci = false
    let finished = false
    const timeout = setTimeout(() => finish(new Error('The engine did not respond to UCI within 10 seconds.')), 10_000)

    function finish(error) {
      if (finished) return
      finished = true
      clearTimeout(timeout)
      lines.close()
      child.kill()
      if (error) reject(error)
      else resolve(name)
    }

    child.once('error', () => finish(new Error('Could not start the selected engine.')))
    child.once('exit', () => finish(new Error('The engine quit before it was ready.')))
    lines.on('line', raw => {
      const line = raw.trim()
      if (line.startsWith('id name ')) name = line.slice(8).trim().slice(0, 100) || name
      if (line === 'uciok') {
        speaksUci = true
        child.stdin.write('isready\n')
      }
      if (speaksUci && line === 'readyok') finish()
    })
    child.stdin.write('uci\n')
  })
}

function setupNativeEngine({ reader, configFile, origin }) {
  let selected = null
  try {
    const config = JSON.parse(readFileSync(configFile, 'utf8'))
    if (typeof config?.name === 'string' && isEnginePath(config.file)) selected = config
  } catch {
    // The bundled engine is used until an external engine is configured.
  }
  let running = null
  let choosing = false
  const sender = reader.webContents

  function trusted(event) {
    return event.sender === sender && event.senderFrame && event.senderFrame === sender.mainFrame &&
      new URL(event.senderFrame.url).origin === origin
  }

  function stop() {
    if (!running) return
    const { child, lines } = running
    running = null
    lines.close()
    child.kill()
  }

  function emit(id, message) {
    if (running?.id === id && !sender.isDestroyed()) sender.send('uci:message', id, message)
  }

  function choose(next) {
    const staging = configFile + '.tmp'
    writeFileSync(staging, JSON.stringify(next))
    renameSync(staging, configFile)
    stop()
    selected = next
    if (!sender.isDestroyed()) sender.send('uci:selection', selected?.name ?? null)
  }

  ipcMain.on('uci:selected', event => {
    event.returnValue = trusted(event) ? selected?.name ?? null : null
  })
  ipcMain.on('uci:start', (event, id) => {
    if (!trusted(event) || !Number.isSafeInteger(id) || !selected) return
    stop()
    const child = launch(selected.file)
    const lines = createInterface({ input: child.stdout })
    running = { id, child, lines }
    lines.on('line', line => emit(id, { line: line.trim() }))
    child.once('error', () => emit(id, { error: 'The engine could not start. Choose its executable again or use bundled Stockfish.' }))
    child.once('exit', () => emit(id, { error: 'The engine stopped unexpectedly.' }))
  })
  ipcMain.on('uci:command', (event, id, command) => {
    if (!trusted(event) || !running || running.id !== id || typeof command !== 'string') return
    const allowed = /^(uci|isready|stop|ucinewgame|setoption name MultiPV value [1-9]\d?|go depth [1-9]\d?|position fen [prnbqkPRNBQK1-8/]+ [wb] (?:[KQkq]{1,4}|-) (?:[a-h][36]|-) \d+ \d+)$/
    if (command.length <= 150 && !/[\r\n]/.test(command) && allowed.test(command)) {
      running.child.stdin.write(command + '\n')
    }
  })
  ipcMain.on('uci:stop', (event, id) => {
    if (trusted(event) && running?.id === id) stop()
  })
  sender.on('render-process-gone', stop)
  sender.on('destroyed', stop)
  sender.on('did-start-navigation', event => {
    if (event.isMainFrame && !event.isSameDocument) stop()
  })

  return [
    {
      label: windows ? 'Choose UCI engine (.exe)…' : 'Choose UCI engine…',
      click: async () => {
        if (choosing) return
        choosing = true
        try {
          const result = await dialog.showOpenDialog(reader, {
            title: 'Choose a chess engine you trust',
            properties: ['openFile'],
            ...(windows ? { filters: [{ name: 'Windows chess engine', extensions: ['exe'] }] } : {}),
          })
          if (result.canceled) return
          const [file] = result.filePaths
          if (!isEnginePath(file)) throw new Error(windows ? 'Choose a Windows .exe file.' : 'Choose a Linux engine executable.')
          if (!windows) checkLinuxEngine(file)
          const name = await probe(file)
          choose({ file, name })
        } catch (error) {
          if (!reader.isDestroyed()) await dialog.showMessageBox(reader, {
            type: 'warning',
            title: 'Could not use that engine',
            message: 'FolioChess kept your current engine.',
            detail: error.message,
          })
        } finally {
          choosing = false
        }
      },
    },
    { label: 'Use bundled Stockfish', click: async () => {
      if (choosing) return
      try {
        choose(null)
      } catch (error) {
        await dialog.showMessageBox(reader, { type: 'warning', message: 'Could not save the engine setting.', detail: error.message })
      }
    } },
  ]
}

module.exports = { setupNativeEngine }
