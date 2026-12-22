const { contextBridge, ipcRenderer } = require('electron')

let nextEngineId = 0

if (process.platform === 'win32') {
  contextBridge.exposeInMainWorld('folioChessOcr', {
    recognize: png => ipcRenderer.invoke('pdf:ocr', png),
  })
}

contextBridge.exposeInMainWorld('folioChessEngine', {
  openMenu: (x, y) => ipcRenderer.send('uci:menu', x, y),
  selected: () => ipcRenderer.sendSync('uci:selected'),
  onSelection: callback => {
    const listener = (_event, name) => callback(name)
    ipcRenderer.on('uci:selection', listener)
    return () => ipcRenderer.off('uci:selection', listener)
  },
  start: callback => {
    const id = ++nextEngineId
    const listener = (_event, engineId, message) => {
      if (engineId === id) callback(message)
    }
    ipcRenderer.on('uci:message', listener)
    ipcRenderer.send('uci:start', id)
    return {
      send: command => ipcRenderer.send('uci:command', id, command),
      terminate: () => {
        ipcRenderer.off('uci:message', listener)
        ipcRenderer.send('uci:stop', id)
      },
    }
  },
})
