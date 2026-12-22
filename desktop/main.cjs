const { app, BrowserWindow, ipcMain, Menu, net, session, shell } = require('electron')
const { readdirSync } = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { setupNativeEngine } = require('./native-engine.cjs')

const origin = 'https://foliochess.invalid'
const site = path.join(__dirname, 'site')

function openExternal(url) {
  const { protocol } = new URL(url)
  if (['https:', 'http:', 'mailto:'].includes(protocol)) {
    shell.openExternal(url).catch(console.error)
  }
}

function registerSite() {
  // The reserved hostname gives workers and IndexedDB a stable, secure origin.
  // The app's asset requests are fulfilled from the package without a server.
  const files = new Map(readdirSync(site, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => {
      const file = path.join(entry.parentPath, entry.name)
      const urlPath = path.relative(site, file).split(path.sep).map(encodeURIComponent).join('/')
      return ['/' + urlPath, pathToFileURL(file).href]
    }))

  session.defaultSession.protocol.handle('https', async request => {
    const url = new URL(request.url)
    if (url.origin !== origin) return net.fetch(request, { bypassCustomProtocolHandlers: true })

    const file = files.get(url.pathname === '/' ? '/index.html' : url.pathname)
    if (!file) return new Response(null, { status: 404 })
    return net.fetch(file)
  })

  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback) => {
    callback(permission === 'clipboard-sanitized-write')
  })
}

function openReader() {
  const reader = new BrowserWindow({
    title: 'FolioChess',
    width: 1440,
    height: 900,
    minWidth: 420,
    minHeight: 540,
    icon: path.join(site, 'apple-touch-icon.png'),
    backgroundColor: '#1c1915',
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  })

  reader.webContents.on('will-navigate', event => {
    if (new URL(event.url).origin === origin) return
    event.preventDefault()
    openExternal(event.url)
  })
  reader.webContents.setWindowOpenHandler(({ url }) => {
    // Upstream PGN export opens a blank tab while Lichess imports the game.
    if (url === 'about:blank') {
      return { action: 'allow', overrideBrowserWindowOptions: { width: 520, height: 240 } }
    }
    openExternal(url)
    return { action: 'deny' }
  })
  reader.webContents.on('did-create-window', popup => {
    popup.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    popup.webContents.on('will-navigate', event => {
      event.preventDefault()
      openExternal(event.url)
      setImmediate(() => {
        if (!popup.isDestroyed()) popup.close()
      })
    })
  })
  return reader
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('window-all-closed', () => app.quit())
  app.whenReady().then(() => {
    app.setAppUserModelId('org.foliochess.desktop')
    registerSite()
    const reader = openReader()
    if (process.platform === 'win32') require('./native-ocr.cjs').setupNativeOcr(ipcMain, reader, origin)
    const engineMenu = setupNativeEngine({
      reader,
      configFile: path.join(app.getPath('userData'), 'engine.json'),
      origin,
    })
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ label: 'Engine', submenu: engineMenu }]))
    reader.setAutoHideMenuBar(true)
    reader.setMenuBarVisibility(false)
    ipcMain.on('uci:menu', (event, x, y) => {
      if (reader.isDestroyed() || event.sender !== reader.webContents ||
          event.senderFrame !== reader.webContents.mainFrame || !event.senderFrame.url.startsWith(`${origin}/`) ||
          !Number.isInteger(x) || !Number.isInteger(y)) return
      const [width, height] = reader.getContentSize()
      if (x >= 0 && y >= 0 && x < width && y < height) {
        Menu.getApplicationMenu()?.items[0].submenu?.popup({ window: reader, x, y })
      }
    })
    reader.loadURL(origin)
    app.on('second-instance', () => {
      if (reader.isDestroyed()) return
      if (reader.isMinimized()) reader.restore()
      reader.focus()
    })
  }).catch(error => {
    console.error(error)
    app.exit(1)
  })
}
