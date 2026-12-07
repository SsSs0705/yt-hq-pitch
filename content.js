// content.js
const STORAGE_ENABLED_KEY = 'ytHqPitchEnabled';

let extensionEnabled = true;
let enabledLoaded = false;
let audioCtx = null;
let workletNode = null;
let hookedVideo = null;
let currentVideo = null;
let isSettingUp = false;
let lastHref = location.href;

// ページ単位でリセットされる設定
let currentSemitones = 0.0;
let currentMidGain = 1.0; // 0.0 ～ 1.0
let repeatA = null;     // 秒 (number | null)
let repeatB = null;     // 秒 (number | null)
let repeatActive = false;

const mediaSourceMap = new WeakMap();
let rafId = null;

function getEffectiveSemitones() {
  return extensionEnabled ? currentSemitones : 0.0;
}

function getEffectiveMidGain() {
  return extensionEnabled ? currentMidGain : 1.0;
}

function postCurrentSettings() {
  if (!workletNode) return;
  try {
    const pitch = getEffectiveSemitones();
    const midGain = getEffectiveMidGain();
    workletNode.port.postMessage({
      type: 'SYNC_STATE',
      semitones: pitch,
      midGain
    });
    workletNode.port.postMessage({ type: 'SET_PITCH', value: pitch });
    workletNode.port.postMessage({ type: 'SET_MID_GAIN', value: midGain });
  } catch (err) {
    console.warn('[YT HQ Pitch] postCurrentSettings failed:', err);
  }
}

function resetTrackSettings() {
  currentSemitones = 0.0;
  currentMidGain = 1.0;
  repeatA = null;
  repeatB = null;
  repeatActive = false;
  postCurrentSettings();
  if (workletNode) {
    try {
      workletNode.port.postMessage({ type: 'RESET' });
    } catch (_) {
      // 無視
    }
  }
}

function checkNavigation() {
  if (location.href !== lastHref) {
    lastHref = location.href;
    resetTrackSettings();
  }
}

function checkAbLoop() {
  if (!extensionEnabled || !repeatActive) return;
  if (repeatA === null || repeatB === null) return;
  if (repeatB <= repeatA) return;

  const video = currentVideo || hookedVideo || document.querySelector('video.html5-main-video');
  if (!video || video.seeking) return;

  if (video.currentTime >= repeatB - 0.02) {
    video.currentTime = repeatA;
    if (workletNode) {
      try {
        workletNode.port.postMessage({ type: 'RESET' });
      } catch (_) {
        // 無視
      }
    }
  }
}

function startLoopWatcher() {
  if (rafId !== null) return;
  const tick = () => {
    checkAbLoop();
    rafId = requestAnimationFrame(tick);
  };
  rafId = requestAnimationFrame(tick);
}

function fetchWasmBytesViaBackground() {
  return new Promise((resolve, reject) => {
    if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
      reject(new Error('chrome.runtime.sendMessage unavailable'));
      return;
    }
    try {
      chrome.runtime.sendMessage({ type: 'GET_WASM_BYTES' }, (response) => {
        if (chrome.runtime?.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        if (!response || !response.ok || !Array.isArray(response.bytes)) {
          reject(new Error(response?.error || 'Failed to get WASM bytes from background'));
          return;
        }
        const uint8 = new Uint8Array(response.bytes);
        resolve(uint8.buffer);
      });
    } catch (err) {
      reject(err);
    }
  });
}

function loadEnabledSetting(callback) {
  const applyValue = (val) => {
    if (typeof val === 'boolean') {
      extensionEnabled = val;
    }
    enabledLoaded = true;
    if (callback) callback(extensionEnabled);
  };

  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    try {
      chrome.storage.local.get([STORAGE_ENABLED_KEY], (res) => {
        if (!chrome.runtime?.lastError && res && typeof res[STORAGE_ENABLED_KEY] === 'boolean') {
          applyValue(res[STORAGE_ENABLED_KEY]);
          return;
        }
        requestEnabledFromBackground(applyValue);
      });
      return;
    } catch (_) {
      // フォールバックへ
    }
  }

  requestEnabledFromBackground(applyValue);
}

function requestEnabledFromBackground(callback) {
  if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
    try {
      chrome.runtime.sendMessage({ type: 'GET_PERSISTED_DATA' }, (res) => {
        if (!chrome.runtime?.lastError && res && typeof res.enabled === 'boolean') {
          callback(res.enabled);
        } else {
          callback(extensionEnabled);
        }
      });
      return;
    } catch (_) {
      // 無視
    }
  }
  callback(extensionEnabled);
}

function persistEnabledSetting(enabled) {
  extensionEnabled = Boolean(enabled);
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    try {
      chrome.storage.local.set({ [STORAGE_ENABLED_KEY]: extensionEnabled }, () => {
        void chrome.runtime?.lastError;
      });
    } catch (_) {
      // 無視
    }
  }
  if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
    try {
      chrome.runtime.sendMessage({ type: 'SAVE_ENABLED_STATE', enabled: extensionEnabled }, () => {
        void chrome.runtime?.lastError;
      });
    } catch (_) {
      // 無視
    }
  }
}

async function initAudioContext() {
  if (!extensionEnabled) return;
  if (audioCtx && workletNode) {
    postCurrentSettings();
    return;
  }

  const AudioCtxClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtxClass) {
    throw new Error('AudioContext not supported');
  }

  if (!audioCtx) {
    audioCtx = new AudioCtxClass({ latencyHint: 'playback' });
  }

  const wasmUrl = chrome.runtime.getURL('wasm/stretch.wasm');
  const processorUrl = chrome.runtime.getURL('pitch-processor.js');

  const wasmBytes = await fetchWasmBytesViaBackground();

  await audioCtx.audioWorklet.addModule(processorUrl);

  const node = new AudioWorkletNode(audioCtx, 'hq-pitch-processor', {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [2],
    processorOptions: {
      wasmBytes,
      wasmUrl,
      initialSemitones: getEffectiveSemitones(),
      initialMidGain: getEffectiveMidGain()
    }
  });

  node.port.onmessage = (event) => {
    if (event.data?.type === 'ERROR') {
      console.error('[YT HQ Pitch] Worklet error:', event.data.error);
    } else if (event.data?.type === 'READY') {
      postCurrentSettings();
    }
  };

  node.connect(audioCtx.destination);
  workletNode = node;
  postCurrentSettings();
}

function attachVideoListeners(videoElement) {
  if (!videoElement || videoElement.dataset.hqPitchListenersAttached) return;
  videoElement.dataset.hqPitchListenersAttached = 'true';

  videoElement.addEventListener('timeupdate', () => {
    checkAbLoop();
  });

  videoElement.addEventListener('seeked', () => {
    if (extensionEnabled && workletNode) {
      try {
        workletNode.port.postMessage({ type: 'RESET' });
      } catch (_) {
        // 無視
      }
    }
  });

  videoElement.addEventListener('play', () => {
    currentVideo = videoElement;
    if (!extensionEnabled) return;
    if (audioCtx && audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
    if (workletNode) {
      try {
        workletNode.port.postMessage({ type: 'RESET' });
      } catch (_) {
        // 無視
      }
    }
  });
}

async function setupAudioPipeline(videoElement) {
  if (!videoElement) return;
  currentVideo = videoElement;
  attachVideoListeners(videoElement);

  if (!enabledLoaded || !extensionEnabled) return;
  if (isSettingUp) return;
  if (hookedVideo === videoElement && workletNode) {
    postCurrentSettings();
    return;
  }
  isSettingUp = true;

  try {
    await initAudioContext();

    if (!workletNode) {
      throw new Error('workletNode is not initialized');
    }

    if (!videoElement.dataset.hqPitchHooked) {
      let source = mediaSourceMap.get(videoElement);
      if (!source) {
        try {
          source = audioCtx.createMediaElementSource(videoElement);
          mediaSourceMap.set(videoElement, source);
        } catch (mediaErr) {
          console.warn('[YT HQ Pitch] Video already bound:', mediaErr);
          source = null;
        }
      }

      if (source) {
        source.disconnect();
        source.connect(workletNode);
      }

      videoElement.dataset.hqPitchHooked = 'true';
    } else if (audioCtx) {
      const existingSource = mediaSourceMap.get(videoElement);
      if (existingSource) {
        try {
          existingSource.disconnect();
          existingSource.connect(workletNode);
        } catch (_) {
          // 無視
        }
      }
    }

    hookedVideo = videoElement;
    postCurrentSettings();
  } catch (err) {
    console.error('[YT HQ Pitch] Setup error:', err);
  } finally {
    isSettingUp = false;
  }
}

function scanForVideo() {
  checkNavigation();
  const video = document.querySelector('video.html5-main-video');
  if (video) {
    currentVideo = video;
    attachVideoListeners(video);
    if (enabledLoaded && extensionEnabled && video !== hookedVideo) {
      setupAudioPipeline(video);
    }
  }
}

function getCurrentPlaybackTime() {
  const video = currentVideo || hookedVideo || document.querySelector('video.html5-main-video');
  if (!video || !Number.isFinite(video.currentTime)) return 0;
  return Math.max(0, Math.round(video.currentTime * 10) / 10);
}

function getStatePayload() {
  return {
    enabled: extensionEnabled,
    semitones: currentSemitones,
    midGain: currentMidGain,
    repeatA,
    repeatB,
    repeatActive,
    currentTime: getCurrentPlaybackTime()
  };
}

if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
  try {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName === 'local' && changes[STORAGE_ENABLED_KEY]) {
        extensionEnabled = Boolean(changes[STORAGE_ENABLED_KEY].newValue);
        enabledLoaded = true;
        postCurrentSettings();
        if (extensionEnabled) {
          scanForVideo();
        }
      }
    });
  } catch (_) {
    // 無視
  }
}

window.addEventListener('yt-navigate-finish', () => {
  lastHref = location.href;
  resetTrackSettings();
  scanForVideo();
});

window.addEventListener('popstate', () => {
  checkNavigation();
});

const observerTarget = document.body || document.documentElement;
if (observerTarget) {
  const observer = new MutationObserver(scanForVideo);
  observer.observe(observerTarget, { childList: true, subtree: true });
}

startLoopWatcher();

loadEnabledSetting(() => {
  postCurrentSettings();
  scanForVideo();
});

if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || !msg.type) return false;

    if (msg.type === 'GET_STATE' || msg.type === 'GET_PITCH') {
      if (!enabledLoaded) {
        loadEnabledSetting(() => {
          sendResponse(getStatePayload());
        });
        return true;
      }
      sendResponse(getStatePayload());
      return false;
    }

    if (msg.type === 'SET_EXTENSION_ENABLED') {
      persistEnabledSetting(Boolean(msg.enabled));
      enabledLoaded = true;
      if (extensionEnabled) {
        const targetVideo = currentVideo || hookedVideo || document.querySelector('video.html5-main-video');
        if (targetVideo) {
          setupAudioPipeline(targetVideo);
        }
        if (audioCtx && audioCtx.state === 'suspended') {
          audioCtx.resume().catch(() => {});
        }
      }
      postCurrentSettings();
      sendResponse(getStatePayload());
      return false;
    }

    if (msg.type === 'UPDATE_PITCH') {
      currentSemitones = Math.max(-12, Math.min(12, Math.round((parseFloat(msg.semitones) || 0.0) * 10) / 10));
      if (extensionEnabled) {
        const targetVideo = currentVideo || hookedVideo || document.querySelector('video.html5-main-video');
        if (targetVideo && (!hookedVideo || !workletNode)) {
          setupAudioPipeline(targetVideo);
        }
        if (audioCtx && audioCtx.state === 'suspended') {
          audioCtx.resume().catch(() => {});
        }
      }
      postCurrentSettings();
      sendResponse(getStatePayload());
      return false;
    }

    if (msg.type === 'UPDATE_MID_GAIN') {
      const g = parseFloat(msg.midGain);
      currentMidGain = Number.isFinite(g) ? Math.max(0.0, Math.min(1.0, Math.round(g * 100) / 100)) : 1.0;
      if (extensionEnabled) {
        const targetVideo = currentVideo || hookedVideo || document.querySelector('video.html5-main-video');
        if (targetVideo && (!hookedVideo || !workletNode)) {
          setupAudioPipeline(targetVideo);
        }
        if (audioCtx && audioCtx.state === 'suspended') {
          audioCtx.resume().catch(() => {});
        }
      }
      postCurrentSettings();
      sendResponse(getStatePayload());
      return false;
    }

    if (msg.type === 'SET_REPEAT_POINT') {
      const point = msg.point === 'B' ? 'B' : 'A';
      const sec = Number.isFinite(parseFloat(msg.time))
        ? Math.max(0, Math.round(parseFloat(msg.time) * 10) / 10)
        : getCurrentPlaybackTime();

      if (point === 'A') {
        repeatA = sec;
        if (repeatB !== null && repeatB <= repeatA) {
          repeatB = Math.round((repeatA + 5) * 10) / 10;
        }
      } else {
        repeatB = sec;
        if (repeatA === null) {
          repeatA = Math.max(0, Math.round((repeatB - 5) * 10) / 10);
        }
      }

      if (repeatA !== null && repeatB !== null && repeatB > repeatA) {
        repeatActive = true;
      }

      sendResponse(getStatePayload());
      return false;
    }

    if (msg.type === 'SHIFT_REPEAT_POINT') {
      const point = msg.point === 'B' ? 'B' : 'A';
      const delta = parseFloat(msg.delta) || 0;
      if (point === 'A' && repeatA !== null) {
        repeatA = Math.max(0, Math.round((repeatA + delta) * 10) / 10);
        if (repeatB !== null && repeatB <= repeatA) {
          repeatB = Math.round((repeatA + 0.1) * 10) / 10;
        }
      } else if (point === 'B' && repeatB !== null) {
        repeatB = Math.max(0, Math.round((repeatB + delta) * 10) / 10);
        if (repeatA !== null && repeatB <= repeatA) {
          repeatA = Math.max(0, Math.round((repeatB - 0.1) * 10) / 10);
        }
      }
      sendResponse(getStatePayload());
      return false;
    }

    if (msg.type === 'TOGGLE_REPEAT_ACTIVE') {
      if (typeof msg.active === 'boolean') {
        repeatActive = msg.active && repeatA !== null && repeatB !== null && repeatB > repeatA;
      } else if (repeatA !== null && repeatB !== null && repeatB > repeatA) {
        repeatActive = !repeatActive;
      } else {
        repeatActive = false;
      }
      sendResponse(getStatePayload());
      return false;
    }

    if (msg.type === 'CLEAR_REPEAT') {
      repeatA = null;
      repeatB = null;
      repeatActive = false;
      sendResponse(getStatePayload());
      return false;
    }

    if (msg.type === 'APPLY_STATE') {
      if (typeof msg.semitones === 'number') {
        currentSemitones = Math.max(-12, Math.min(12, Math.round(msg.semitones * 10) / 10));
      }
      if (typeof msg.midGain === 'number') {
        currentMidGain = Math.max(0.0, Math.min(1.0, Math.round(msg.midGain * 100) / 100));
      }
      repeatA = typeof msg.repeatA === 'number' && Number.isFinite(msg.repeatA) ? Math.max(0, msg.repeatA) : null;
      repeatB = typeof msg.repeatB === 'number' && Number.isFinite(msg.repeatB) ? Math.max(0, msg.repeatB) : null;
      repeatActive = Boolean(msg.repeatActive) && repeatA !== null && repeatB !== null && repeatB > repeatA;

      if (extensionEnabled && audioCtx && audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
      }
      postCurrentSettings();
      sendResponse(getStatePayload());
      return false;
    }

    if (msg.type === 'RESET_ALL') {
      resetTrackSettings();
      sendResponse(getStatePayload());
      return false;
    }

    return false;
  });
}