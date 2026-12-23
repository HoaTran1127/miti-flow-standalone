'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const INVOKE_CHANNELS = new Set([
  'miti:muse',
  'history:list',
  'history:search',
  'history:getAudio',
  'history:archive',
  'history:delete',
  'history:deleteAll',
  'history:retry',
  'history:export',
  'history:importLegacy',
  'dictionary:list',
  'dictionary:upsert',
  'dictionary:delete',
  'dictionary:star',
  'insights:get',
  'insights:heatmap',
  'insights:stats',
  'settings:getMainState',
  'settings:setPrefs',
  'settings:getShortcuts',
  'settings:setShortcuts',
  'settings:getAudioDevices',
  'settings:setAudioDevice',
  // [LAUNCH-AT-STARTUP] Đọc/ghi mục khởi động cùng Windows (Login Item thật, không phải file cũ).
  'settings:getStartup',
  'settings:setStartup',
  'app:openMuse',
  'app:toggleMonitor',
  'app:openExternal',
  'app:quit',
  'app:windowAction',
  'app:getVersion',
  'overlay:action',
  'overlay:uiEvent',
  'radial:uiEvent',
  // [UI5TAB] 5 tab chuyen biet: moi kenh lo mot viec, tra ket qua thuc ngay.
  'voice:state',
  'voice:micProbe',
  'typing:state',
  'typing:save',
  'typing:radialSave',
  'dict:state',
  'dict:upsert',
  'dict:delete',
  'dict:star',
  'dict:swapAct',
  'dict:rawRescue',
  'dict:snippets',
  // [DOIT3-7.4] Nhãn nguyên văn cho corpus huấn luyện Whisper (chỉ đọc/ghi file trên máy).
  'corpus:get',
  'corpus:stats',
  'corpus:save',
  'prompt:catalog',
  'prompt:get',
  'prompt:save',
  'prompt:reset',
  'prompt:preview',
  'prompt:cards',
  'prompt:cardSave',
  'prompt:cardDelete',
  'prompt:cardReset',
  'ai:state',
  // [FIX-SSOT] Mot nguon trang thai AI cho footer + moi tab; kiem phien Muse that.
  'ai:status',
  'ai:museCheck',
  'sys:state',
  'sys:logTail',
  'sys:openLogFolder',
]);

const LISTEN_CHANNELS = new Set([
  'history:needsUpdate',
  'dictionary:needsUpdate',
  'miti:writing-sync',
  'miti:mode-changed',
  'miti:dictation-state',
  'ai:updated',
  'hub:openSettings',
  'hub:openPage',
  'mic:level',
]);

contextBridge.exposeInMainWorld('mitiApi', {
  invoke(channel, payload) {
    if (!INVOKE_CHANNELS.has(channel)) {
      return Promise.reject(new Error(`Unauthorized IPC channel: ${channel}`));
    }
    return ipcRenderer.invoke(channel, payload);
  },
  on(channel, callback) {
    if (!LISTEN_CHANNELS.has(channel) || typeof callback !== 'function') {
      return () => {};
    }
    const listener = (_event, data) => callback(data);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },
  // [DOIT2] Ô Key Recorder đang chờ bấm phím: báo lên main để tạm ngắt hook nền
  // (`micwatch` + `typingmanualscope`) trong lúc ghi, rồi phục hồi ngay khi ghi xong / blur / huỷ.
  // Chỉ bật/tắt cờ — renderer không tự đẩy tổ hợp phím nào xuống worker.
  setHotkeyCapture(payload) {
    try {
      ipcRenderer.send('hotkeys:capture', { active: !!(payload && payload.active) });
    } catch {}
  },
});
