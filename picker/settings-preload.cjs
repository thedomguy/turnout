const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('turnoutSettings', {
  load: () => ipcRenderer.invoke('settings:load'),
  save: (changes) => ipcRenderer.invoke('settings:save', changes),
  describe: (url) => ipcRenderer.invoke('settings:describe', url),
  learned: (op) => ipcRenderer.invoke('settings:learned', op),
  openConfig: () => ipcRenderer.send('settings:open-config'),
  onChanged(cb) {
    ipcRenderer.on('settings:changed', () => cb())
  },
})
