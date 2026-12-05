'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const OVERLAY_INVOKE = new Set(['overlay:action', 'overlay:uiEvent', 'radial:uiEvent']);

contextBridge.exposeInMainWorld('mitiApi', {
  invoke(channel, payload) {
    if (!OVERLAY_INVOKE.has(channel)) {
      return Promise.reject(new Error(`Unauthorized overlay IPC channel: ${channel}`));
    }
    return ipcRenderer.invoke(channel, payload);
  },
  on() {
    return () => {};
  },
});

contextBridge.exposeInMainWorld('mitiOverlayApi', {
  sendAction(payload) {
    return ipcRenderer.invoke('overlay:action', payload);
  },
  sendUiEvent(payload) {
    return ipcRenderer.invoke('overlay:uiEvent', payload);
  },
  sendRadialEvent(payload) {
    return ipcRenderer.invoke('radial:uiEvent', payload);
  },
  onState(callback) {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('overlay:state', listener);
    return () => ipcRenderer.removeListener('overlay:state', listener);
  },
});
