// popup.js
const STORAGE_ENABLED_KEY = 'ytHqPitchEnabled';
const STORAGE_PRESETS_KEY = 'ytHqPitchPresets';
const DEFAULT_PRESET_NAME = 'デフォルト';

const powerBtn = document.getElementById('powerBtn');
const resetAllBtn = document.getElementById('resetAllBtn');
const disabledBanner = document.getElementById('disabledBanner');
const controlsWrap = document.getElementById('controlsWrap');

const pitchSlider = document.getElementById('pitchSlider');
const pitchVal = document.getElementById('pitchVal');

const midMuteBtn = document.getElementById('midMuteBtn');
const midVolSlider = document.getElementById('midVolSlider');
const midVolVal = document.getElementById('midVolVal');
const midStatusText = document.getElementById('midStatusText');

const setABtn = document.getElementById('setABtn');
const setBBtn = document.getElementById('setBBtn');
const aTimeInput = document.getElementById('aTimeInput');
const bTimeInput = document.getElementById('bTimeInput');
const aMinus1Btn = document.getElementById('aMinus1Btn');
const aPlus1Btn = document.getElementById('aPlus1Btn');
const bMinus1Btn = document.getElementById('bMinus1Btn');
const bPlus1Btn = document.getElementById('bPlus1Btn');
const toggleLoopBtn = document.getElementById('toggleLoopBtn');
const clearRepeatBtn = document.getElementById('clearRepeatBtn');
const repeatStatusText = document.getElementById('repeatStatusText');

const presetSelect = document.getElementById('presetSelect');
const presetNameInput = document.getElementById('presetNameInput');
const savePresetBtn = document.getElementById('savePresetBtn');
const deletePresetBtn = document.getElementById('deletePresetBtn');
const deleteConfirmBox = document.getElementById('deleteConfirmBox');
const deleteConfirmText = document.getElementById('deleteConfirmText');
const cancelDeleteBtn = document.getElementById('cancelDeleteBtn');
const confirmDeleteBtn = document.getElementById('confirmDeleteBtn');

let state = {
  enabled: true,
  semitones: 0.0,
  midGain: 1.0,
  repeatA: null,
  repeatB: null,
  repeatActive: false,
  currentTime: 0
};

let lastNonZeroMidGain = 1.0;
let presets = [];
let pendingDeleteIndex = null;
let selectedPresetIndex = null;
let isPresetDirty = false;
let prevIsPresetDirty = false;

function createDefaultPreset() {
  return {
    name: DEFAULT_PRESET_NAME,
    semitones: 0.0,
    midGain: 1.0,
    repeatA: null,
    repeatB: null,
    repeatActive: false,
    isDefault: true
  };
}

function normalizePresets(rawList) {
  const defaultPreset = createDefaultPreset();
  const list = Array.isArray(rawList) ? rawList : [];
  const filtered = [];

  for (const item of list) {
    if (!item || typeof item.name !== 'string') continue;
    const trimmedName = item.name.trim();
    if (!trimmedName) continue;
    if (trimmedName === DEFAULT_PRESET_NAME || item.isDefault) continue;
    filtered.push({
      name: trimmedName,
      semitones: typeof item.semitones === 'number' ? item.semitones : 0.0,
      midGain: typeof item.midGain === 'number' ? item.midGain : 1.0,
      repeatA: typeof item.repeatA === 'number' ? item.repeatA : null,
      repeatB: typeof item.repeatB === 'number' ? item.repeatB : null,
      repeatActive: Boolean(item.repeatActive)
    });
  }

  return [defaultPreset, ...filtered];
}

function isPresetModified(preset, currentState) {
  if (!preset) return false;
  const pSemi = Math.round((Number(preset.semitones) || 0) * 10) / 10;
  const cSemi = Math.round((Number(currentState.semitones) || 0) * 10) / 10;
  if (pSemi !== cSemi) return true;

  const pGain = Math.round((Number(preset.midGain) ?? 1) * 100) / 100;
  const cGain = Math.round((Number(currentState.midGain) ?? 1) * 100) / 100;
  if (pGain !== cGain) return true;

  const pA = typeof preset.repeatA === 'number' ? preset.repeatA : null;
  const cA = typeof currentState.repeatA === 'number' ? currentState.repeatA : null;
  if (pA !== cA) return true;

  const pB = typeof preset.repeatB === 'number' ? preset.repeatB : null;
  const cB = typeof currentState.repeatB === 'number' ? currentState.repeatB : null;
  if (pB !== cB) return true;

  const pActive = Boolean(preset.repeatActive);
  const cActive = Boolean(currentState.repeatActive);
  if (pActive !== cActive) return true;

  return false;
}

function appendSingleStar(name) {
  const trimmed = String(name || '').trim();
  if (!trimmed) return '*';
  return `${trimmed} *`;
}

function removeSingleStar(name) {
  return String(name || '').replace(/\s*\*$/, '').trim();
}

function syncDirtyState() {
  if (selectedPresetIndex === null || !presets[selectedPresetIndex]) {
    isPresetDirty = false;
    prevIsPresetDirty = false;
    return;
  }
  const currentPreset = presets[selectedPresetIndex];
  const modified = isPresetModified(currentPreset, state);
  const isDefault = Boolean(currentPreset.isDefault) || currentPreset.name === DEFAULT_PRESET_NAME;

  if (isDefault && modified) {
    selectedPresetIndex = null;
    isPresetDirty = false;
    prevIsPresetDirty = false;
    presetNameInput.value = '';
    return;
  }

  isPresetDirty = modified;

  if (document.activeElement !== presetNameInput) {
    if (isPresetDirty && !prevIsPresetDirty) {
      const baseName = presetNameInput.value.trim() || currentPreset.name;
      presetNameInput.value = appendSingleStar(baseName);
    } else if (!isPresetDirty && prevIsPresetDirty) {
      presetNameInput.value = removeSingleStar(presetNameInput.value) || currentPreset.name;
    }
  }

  prevIsPresetDirty = isPresetDirty;
}

function hasStorageLocal() {
  return (
    typeof chrome !== 'undefined' &&
    Boolean(chrome.storage) &&
    Boolean(chrome.storage.local)
  );
}

function hideDeleteConfirm() {
  pendingDeleteIndex = null;
  deleteConfirmBox.classList.remove('show');
  deleteConfirmText.textContent = '削除しますか？';
}

function showDeleteConfirm(idx) {
  const target = presets[idx];
  if (!target || target.isDefault || target.name === DEFAULT_PRESET_NAME) return;
  pendingDeleteIndex = idx;
  deleteConfirmText.textContent = `「${target.name}」を削除しますか？`;
  deleteConfirmBox.classList.add('show');
}

function formatTime(sec) {
  if (typeof sec !== 'number' || !Number.isFinite(sec) || sec < 0) return '';
  const totalTenths = Math.round(sec * 10);
  const totalSeconds = Math.floor(totalTenths / 10);
  const tenths = totalTenths % 10;
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  return `${mm}:${ss}.${tenths}`;
}

function parseTimeInput(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (trimmed.includes(':')) {
    const parts = trimmed.split(':');
    if (parts.length !== 2) return null;
    const mins = parseInt(parts[0], 10);
    const secs = parseFloat(parts[1]);
    if (!Number.isFinite(mins) || !Number.isFinite(secs) || mins < 0 || secs < 0) return null;
    return Math.round((mins * 60 + secs) * 10) / 10;
  }

  const sec = parseFloat(trimmed);
  if (!Number.isFinite(sec) || sec < 0) return null;
  return Math.round(sec * 10) / 10;
}

function sendToActiveTab(message, callback) {
  if (typeof chrome === 'undefined' || !chrome.tabs?.query) return;
  try {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (chrome.runtime?.lastError) return;
      const tabId = tabs?.[0]?.id;
      if (!tabId) return;

      chrome.tabs.sendMessage(tabId, message, (res) => {
        if (chrome.runtime?.lastError) return;
        if (callback) callback(res);
      });
    });
  } catch (_) {
    // 無視
  }
}

function renderPresetOptions() {
  presetSelect.innerHTML = '<option value="">-- プリセットを選択 --</option>';
  presets.forEach((p, idx) => {
    const opt = document.createElement('option');
    opt.value = String(idx);
    opt.textContent = p.name;
    presetSelect.appendChild(opt);
  });

  if (selectedPresetIndex !== null && presets[selectedPresetIndex]) {
    presetSelect.value = String(selectedPresetIndex);
    const isDefault =
      Boolean(presets[selectedPresetIndex].isDefault) ||
      presets[selectedPresetIndex].name === DEFAULT_PRESET_NAME;
    deletePresetBtn.disabled = isDefault;
    deletePresetBtn.style.opacity = isDefault ? '0.45' : '1';
  } else {
    selectedPresetIndex = null;
    isPresetDirty = false;
    prevIsPresetDirty = false;
    presetSelect.value = '';
    deletePresetBtn.disabled = true;
    deletePresetBtn.style.opacity = '0.45';
  }
}

function renderUI() {
  powerBtn.textContent = state.enabled ? 'FX: ON' : 'FX: OFF';
  powerBtn.classList.toggle('off', !state.enabled);
  disabledBanner.classList.toggle('show', !state.enabled);
  controlsWrap.classList.toggle('disabled-area', !state.enabled);

  const pitch = Math.max(-12, Math.min(12, Math.round((Number(state.semitones) || 0) * 10) / 10));
  pitchSlider.value = pitch;
  pitchVal.textContent = (pitch > 0 ? '+' : '') + pitch.toFixed(1);

  const gain = Math.max(0, Math.min(1, Number(state.midGain)));
  const pct = Math.round(gain * 100);
  const isMuted = pct === 0;
  if (pct > 0) {
    lastNonZeroMidGain = gain;
  }

  midVolSlider.value = pct;
  midVolVal.textContent = `${pct}%`;
  midMuteBtn.classList.toggle('active', isMuted);
  midMuteBtn.textContent = isMuted ? 'MID MUTED' : 'MID MUTE';
  midStatusText.textContent = isMuted ? 'MID: OFF (0%)' : `MID: ${pct}%`;

  if (document.activeElement !== aTimeInput) {
    aTimeInput.value = formatTime(state.repeatA);
  }
  if (document.activeElement !== bTimeInput) {
    bTimeInput.value = formatTime(state.repeatB);
  }

  const canLoop =
    typeof state.repeatA === 'number' &&
    typeof state.repeatB === 'number' &&
    state.repeatB > state.repeatA;

  toggleLoopBtn.classList.toggle('active', Boolean(state.repeatActive && canLoop));
  toggleLoopBtn.textContent = state.repeatActive && canLoop ? 'LOOP: ON' : 'LOOP: OFF';
  repeatStatusText.textContent = state.repeatActive && canLoop ? 'ACTIVE' : 'OFF';

  syncDirtyState();
  renderPresetOptions();
}

function applyResponseState(res) {
  if (!res) return;
  state = {
    enabled: typeof res.enabled === 'boolean' ? res.enabled : state.enabled,
    semitones: typeof res.semitones === 'number' ? res.semitones : state.semitones,
    midGain: typeof res.midGain === 'number' ? res.midGain : state.midGain,
    repeatA: res.repeatA !== undefined ? res.repeatA : state.repeatA,
    repeatB: res.repeatB !== undefined ? res.repeatB : state.repeatB,
    repeatActive: typeof res.repeatActive === 'boolean' ? res.repeatActive : state.repeatActive,
    currentTime: typeof res.currentTime === 'number' ? res.currentTime : state.currentTime
  };
  renderUI();
}

function persistEnabled(enabled) {
  state.enabled = Boolean(enabled);
  if (hasStorageLocal()) {
    try {
      chrome.storage.local.set({ [STORAGE_ENABLED_KEY]: state.enabled }, () => {
        void chrome.runtime?.lastError;
      });
    } catch (_) {
      // 無視
    }
  }
  if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
    try {
      chrome.runtime.sendMessage({ type: 'SAVE_ENABLED_STATE', enabled: state.enabled }, () => {
        void chrome.runtime?.lastError;
      });
    } catch (_) {
      // 無視
    }
  }
}

function persistPresets(nextPresets) {
  presets = normalizePresets(nextPresets);
  if (hasStorageLocal()) {
    try {
      chrome.storage.local.set({ [STORAGE_PRESETS_KEY]: presets }, () => {
        void chrome.runtime?.lastError;
      });
    } catch (_) {
      // 無視
    }
  }
  if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
    try {
      chrome.runtime.sendMessage({ type: 'SAVE_PRESETS_STATE', presets }, () => {
        void chrome.runtime?.lastError;
      });
    } catch (_) {
      // 無視
    }
  }
}

function loadFromStorage() {
  const applyData = (data) => {
    if (!data) return;
    if (typeof data.enabled === 'boolean') {
      state.enabled = data.enabled;
    }
    presets = normalizePresets(data.presets);
    renderUI();
  };

  if (hasStorageLocal()) {
    try {
      chrome.storage.local.get([STORAGE_ENABLED_KEY, STORAGE_PRESETS_KEY], (res) => {
        if (!chrome.runtime?.lastError && res) {
          applyData({
            enabled: res[STORAGE_ENABLED_KEY],
            presets: res[STORAGE_PRESETS_KEY]
          });
          return;
        }
        requestPersistedFromBackground(applyData);
      });
      return;
    } catch (_) {
      // フォールバックへ
    }
  }

  requestPersistedFromBackground(applyData);
}

function requestPersistedFromBackground(callback) {
  if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
    try {
      chrome.runtime.sendMessage({ type: 'GET_PERSISTED_DATA' }, (res) => {
        if (!chrome.runtime?.lastError && res) {
          callback(res);
        }
      });
    } catch (_) {
      // 無視
    }
  }
}

powerBtn.addEventListener('click', () => {
  const nextEnabled = !state.enabled;
  persistEnabled(nextEnabled);
  renderUI();
  sendToActiveTab({ type: 'SET_EXTENSION_ENABLED', enabled: nextEnabled }, applyResponseState);
});

resetAllBtn.addEventListener('click', () => {
  hideDeleteConfirm();
  state.semitones = 0.0;
  state.midGain = 1.0;
  lastNonZeroMidGain = 1.0;
  state.repeatA = null;
  state.repeatB = null;
  state.repeatActive = false;
  selectedPresetIndex = null;
  isPresetDirty = false;
  prevIsPresetDirty = false;
  presetNameInput.value = '';
  renderUI();
  sendToActiveTab({ type: 'RESET_ALL' }, applyResponseState);
});

function updatePitch(val) {
  const num = Math.max(-12, Math.min(12, Math.round(val * 10) / 10));
  state.semitones = num;
  renderUI();
  sendToActiveTab({ type: 'UPDATE_PITCH', semitones: num }, applyResponseState);
}

pitchSlider.addEventListener('input', (e) => updatePitch(parseFloat(e.target.value)));
document.getElementById('minus1').addEventListener('click', () => updatePitch(state.semitones - 1));
document.getElementById('minus01').addEventListener('click', () => updatePitch(state.semitones - 0.1));
document.getElementById('plus01').addEventListener('click', () => updatePitch(state.semitones + 0.1));
document.getElementById('plus1').addEventListener('click', () => updatePitch(state.semitones + 1));
document.getElementById('resetBtn').addEventListener('click', () => updatePitch(0));

function updateMidGain(gain) {
  const clamped = Math.max(0, Math.min(1, Math.round(gain * 100) / 100));
  state.midGain = clamped;
  if (clamped > 0) {
    lastNonZeroMidGain = clamped;
  }
  renderUI();
  sendToActiveTab({ type: 'UPDATE_MID_GAIN', midGain: clamped }, applyResponseState);
}

midMuteBtn.addEventListener('click', () => {
  if (Math.round(state.midGain * 100) === 0) {
    const restoreGain = lastNonZeroMidGain > 0 ? lastNonZeroMidGain : 1.0;
    updateMidGain(restoreGain);
  } else {
    lastNonZeroMidGain = state.midGain;
    updateMidGain(0.0);
  }
});

midVolSlider.addEventListener('input', (e) => {
  const pct = parseInt(e.target.value, 10) || 0;
  updateMidGain(pct / 100);
});

setABtn.addEventListener('click', () => {
  sendToActiveTab({ type: 'SET_REPEAT_POINT', point: 'A' }, applyResponseState);
});

setBBtn.addEventListener('click', () => {
  sendToActiveTab({ type: 'SET_REPEAT_POINT', point: 'B' }, applyResponseState);
});

function commitManualTimeInput(point, inputEl) {
  const parsed = parseTimeInput(inputEl.value);
  if (parsed === null) {
    inputEl.value = formatTime(point === 'A' ? state.repeatA : state.repeatB);
    return;
  }
  sendToActiveTab({ type: 'SET_REPEAT_POINT', point, time: parsed }, applyResponseState);
}

aTimeInput.addEventListener('change', () => commitManualTimeInput('A', aTimeInput));
aTimeInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    commitManualTimeInput('A', aTimeInput);
    aTimeInput.blur();
  }
});

bTimeInput.addEventListener('change', () => commitManualTimeInput('B', bTimeInput));
bTimeInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    commitManualTimeInput('B', bTimeInput);
    bTimeInput.blur();
  }
});

aMinus1Btn.addEventListener('click', () => {
  sendToActiveTab({ type: 'SHIFT_REPEAT_POINT', point: 'A', delta: -1 }, applyResponseState);
});
aPlus1Btn.addEventListener('click', () => {
  sendToActiveTab({ type: 'SHIFT_REPEAT_POINT', point: 'A', delta: 1 }, applyResponseState);
});
bMinus1Btn.addEventListener('click', () => {
  sendToActiveTab({ type: 'SHIFT_REPEAT_POINT', point: 'B', delta: -1 }, applyResponseState);
});
bPlus1Btn.addEventListener('click', () => {
  sendToActiveTab({ type: 'SHIFT_REPEAT_POINT', point: 'B', delta: 1 }, applyResponseState);
});

toggleLoopBtn.addEventListener('click', () => {
  sendToActiveTab({ type: 'TOGGLE_REPEAT_ACTIVE' }, applyResponseState);
});

clearRepeatBtn.addEventListener('click', () => {
  sendToActiveTab({ type: 'CLEAR_REPEAT' }, applyResponseState);
});

savePresetBtn.addEventListener('click', () => {
  hideDeleteConfirm();
  const customCount = Math.max(0, presets.length - 1);
  const defaultName = `Preset ${customCount + 1}`;
  const rawName = (presetNameInput.value || '').trim();
  const name = rawName || defaultName;

  const entry = {
    name,
    semitones: state.semitones,
    midGain: state.midGain,
    repeatA: state.repeatA,
    repeatB: state.repeatB,
    repeatActive: state.repeatActive,
    isDefault: name === DEFAULT_PRESET_NAME
  };

  const nextPresets = [...presets];
  const existingIdx = nextPresets.findIndex((p) => p.name === name);
  if (existingIdx >= 0) {
    nextPresets[existingIdx] = entry;
  } else {
    nextPresets.push(entry);
  }

  persistPresets(nextPresets);
  const targetIdx = presets.findIndex((p) => p.name === name);
  selectedPresetIndex = targetIdx >= 0 ? targetIdx : null;
  isPresetDirty = false;
  prevIsPresetDirty = false;
  renderUI();
  presetNameInput.value = '';
});

presetSelect.addEventListener('change', () => {
  hideDeleteConfirm();
  if (presetSelect.value === '') {
    selectedPresetIndex = null;
    isPresetDirty = false;
    prevIsPresetDirty = false;
    renderUI();
    return;
  }

  const idx = parseInt(presetSelect.value, 10);
  if (!Number.isFinite(idx) || !presets[idx]) return;
  const p = presets[idx];
  selectedPresetIndex = idx;
  isPresetDirty = false;
  prevIsPresetDirty = false;
  presetNameInput.value = p.name;
  renderUI();

  sendToActiveTab(
    {
      type: 'APPLY_STATE',
      semitones: p.semitones,
      midGain: p.midGain,
      repeatA: p.repeatA,
      repeatB: p.repeatB,
      repeatActive: p.repeatActive
    },
    applyResponseState
  );
});

deletePresetBtn.addEventListener('click', () => {
  const idx = parseInt(presetSelect.value, 10);
  if (!Number.isFinite(idx) || !presets[idx]) return;
  if (presets[idx].isDefault || presets[idx].name === DEFAULT_PRESET_NAME) return;
  showDeleteConfirm(idx);
});

cancelDeleteBtn.addEventListener('click', () => {
  hideDeleteConfirm();
});

confirmDeleteBtn.addEventListener('click', () => {
  if (pendingDeleteIndex === null || !presets[pendingDeleteIndex]) {
    hideDeleteConfirm();
    return;
  }
  if (presets[pendingDeleteIndex].isDefault || presets[pendingDeleteIndex].name === DEFAULT_PRESET_NAME) {
    hideDeleteConfirm();
    return;
  }

  const nextPresets = [...presets];
  nextPresets.splice(pendingDeleteIndex, 1);
  persistPresets(nextPresets);

  selectedPresetIndex = null;
  isPresetDirty = false;
  prevIsPresetDirty = false;
  hideDeleteConfirm();
  renderUI();
});

presets = normalizePresets([]);
renderUI();
loadFromStorage();
sendToActiveTab({ type: 'GET_STATE' }, applyResponseState);