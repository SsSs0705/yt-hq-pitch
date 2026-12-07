// background.js
const STORAGE_ENABLED_KEY = 'ytHqPitchEnabled';
const STORAGE_PRESETS_KEY = 'ytHqPitchPresets';

let memoryEnabled = true;
let memoryPresets = [];

function getStorageArea() {
  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
    return chrome.storage.local;
  }
  return null;
}

function loadPersistedData(callback) {
  const area = getStorageArea();
  if (!area) {
    callback({ enabled: memoryEnabled, presets: memoryPresets });
    return;
  }
  try {
    area.get([STORAGE_ENABLED_KEY, STORAGE_PRESETS_KEY], (res) => {
      if (chrome.runtime?.lastError) {
        callback({ enabled: memoryEnabled, presets: memoryPresets });
        return;
      }
      if (res && typeof res[STORAGE_ENABLED_KEY] === 'boolean') {
        memoryEnabled = res[STORAGE_ENABLED_KEY];
      }
      if (res && Array.isArray(res[STORAGE_PRESETS_KEY])) {
        memoryPresets = res[STORAGE_PRESETS_KEY];
      }
      callback({ enabled: memoryEnabled, presets: memoryPresets });
    });
  } catch (_) {
    callback({ enabled: memoryEnabled, presets: memoryPresets });
  }
}

function saveEnabledState(enabled, callback) {
  memoryEnabled = Boolean(enabled);
  const area = getStorageArea();
  if (!area) {
    if (callback) callback(memoryEnabled);
    return;
  }
  try {
    area.set({ [STORAGE_ENABLED_KEY]: memoryEnabled }, () => {
      void chrome.runtime?.lastError;
      if (callback) callback(memoryEnabled);
    });
  } catch (_) {
    if (callback) callback(memoryEnabled);
  }
}

function savePresetsState(presets, callback) {
  memoryPresets = Array.isArray(presets) ? presets : [];
  const area = getStorageArea();
  if (!area) {
    if (callback) callback(memoryPresets);
    return;
  }
  try {
    area.set({ [STORAGE_PRESETS_KEY]: memoryPresets }, () => {
      void chrome.runtime?.lastError;
      if (callback) callback(memoryPresets);
    });
  } catch (_) {
    if (callback) callback(memoryPresets);
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) {
    return false;
  }

  let responded = false;
  const safeSend = (payload) => {
    if (responded) return;
    responded = true;
    try {
      sendResponse(payload);
    } catch (_) {
      // 無視
    }
  };

  if (msg.type === 'GET_WASM_BYTES') {
    try {
      const wasmUrl = chrome.runtime.getURL('wasm/stretch.wasm');
      fetch(wasmUrl)
        .then((res) => {
          if (!res.ok) {
            throw new Error(`Failed to fetch stretch.wasm: ${res.status}`);
          }
          return res.arrayBuffer();
        })
        .then((buffer) => {
          safeSend({
            ok: true,
            bytes: Array.from(new Uint8Array(buffer))
          });
        })
        .catch((err) => {
          safeSend({
            ok: false,
            error: String(err)
          });
        });
    } catch (err) {
      safeSend({
        ok: false,
        error: String(err)
      });
    }
    return true;
  }

  if (msg.type === 'GET_PERSISTED_DATA') {
    loadPersistedData((data) => {
      safeSend({ ok: true, ...data });
    });
    return true;
  }

  if (msg.type === 'SAVE_ENABLED_STATE') {
    saveEnabledState(Boolean(msg.enabled), (enabled) => {
      safeSend({ ok: true, enabled });
    });
    return true;
  }

  if (msg.type === 'SAVE_PRESETS_STATE') {
    savePresetsState(msg.presets, (presets) => {
      safeSend({ ok: true, presets });
    });
    return true;
  }

  return false;
});