const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('wsb', {
  fetchData:      (timeframe) => ipcRenderer.invoke('fetch-wsb-data', timeframe),
  fetchStockData: (ticker)    => ipcRenderer.invoke('fetch-stock-data', ticker),
  openExternal:   (url)       => ipcRenderer.send('open-external', url)
});
