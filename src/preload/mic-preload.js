'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('micApi', {
  onStart(callback) {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('dictation:audioStart', listener);
    return () => ipcRenderer.removeListener('dictation:audioStart', listener);
  },
  onStop(callback) {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('dictation:audioStop', listener);
    return () => ipcRenderer.removeListener('dictation:audioStop', listener);
  },
  onCue(callback) {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, kind) => callback(kind);
    ipcRenderer.on('media:playCue', listener);
    return () => ipcRenderer.removeListener('media:playCue', listener);
  },
  sendStarted(payload) {
    ipcRenderer.send('dictation:recordingStarted', payload);
  },
  sendChunk(payload) {
    ipcRenderer.send('dictation:audioChunk', payload);
  },
  sendDone(payload) {
    ipcRenderer.send('dictation:recordingDone', payload);
  },
  sendError(payload) {
    ipcRenderer.send('dictation:micAcquisitionFailed', payload);
  },
  // [UI5TAB] Do muc am cho thanh do o tab "Giong noi": nhan yeu cau tu main, tra moc 100 ms.
  onProbe(callback) {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('mic:probe', listener);
    return () => ipcRenderer.removeListener('mic:probe', listener);
  },
  probeReply(payload) {
    ipcRenderer.send('mic:probe-reply', payload);
  },
});
