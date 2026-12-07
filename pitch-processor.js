// pitch-processor.js
if (typeof globalThis.crypto === 'undefined') {
  globalThis.crypto = {
    getRandomValues(typedArray) {
      for (let i = 0; i < typedArray.length; i++) {
        typedArray[i] = Math.floor(Math.random() * 0xffffffff);
      }
      return typedArray;
    }
  };
}

import createStretchModule from './wasm/stretch.mjs';

class HqPitchProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.semitones = 0.0;
    this.midGain = 1.0; // 0.0 (mute) ～ 1.0 (full)
    this.ready = false;
    this.engine = null;
    this.module = null;
    this.wasmMemory = null;

    this.frames = 128;
    this.ptrInL = 0;
    this.ptrInR = 0;
    this.ptrOutL = 0;
    this.ptrOutR = 0;

    this.tempInL = new Float32Array(128);
    this.tempInR = new Float32Array(128);

    const { wasmBytes, wasmUrl } = options.processorOptions || {};

    this.port.onmessage = (event) => {
      const data = event.data || {};
      const { type, value } = data;
      if (type === 'SET_PITCH') {
        this.semitones = Number(value) || 0.0;
        if (this.ready && this.engine && typeof this.module?._set_semitones === 'function') {
          this.module._set_semitones(this.engine, this.semitones);
        }
      } else if (type === 'SET_MID_GAIN') {
        const g = Number(value);
        this.midGain = Number.isFinite(g) ? Math.max(0.0, Math.min(1.0, g)) : 1.0;
      } else if (type === 'SYNC_STATE') {
        if (typeof data.semitones === 'number') {
          this.semitones = data.semitones;
          if (this.ready && this.engine && typeof this.module?._set_semitones === 'function') {
            this.module._set_semitones(this.engine, this.semitones);
          }
        }
        if (typeof data.midGain === 'number') {
          this.midGain = Math.max(0.0, Math.min(1.0, data.midGain));
        }
      } else if (type === 'RESET') {
        if (this.ready && this.engine && typeof this.module?._reset_engine === 'function') {
          this.module._reset_engine(this.engine);
        }
      }
    };

    if (wasmBytes || wasmUrl) {
      this._initWasm(wasmBytes, wasmUrl).catch((err) => {
        this.port.postMessage({ type: 'ERROR', error: String(err) });
      });
    }
  }

  _getHeapF32() {
    if (this.module.HEAPF32) {
      return this.module.HEAPF32;
    }
    if (this.wasmMemory) {
      return new Float32Array(this.wasmMemory.buffer);
    }
    throw new Error('WASM memory buffer not accessible');
  }

  _allocBuffers(frames) {
    if (this.module) {
      if (this.ptrInL) this.module._free(this.ptrInL);
      if (this.ptrInR) this.module._free(this.ptrInR);
      if (this.ptrOutL) this.module._free(this.ptrOutL);
      if (this.ptrOutR) this.module._free(this.ptrOutR);
    }
    this.frames = frames;
    const byteSize = frames * 4;
    this.ptrInL = this.module._malloc(byteSize);
    this.ptrInR = this.module._malloc(byteSize);
    this.ptrOutL = this.module._malloc(byteSize);
    this.ptrOutR = this.module._malloc(byteSize);

    this.tempInL = new Float32Array(frames);
    this.tempInR = new Float32Array(frames);
  }

  async _initWasm(wasmBytes, wasmUrl) {
    if (typeof createStretchModule !== 'function') {
      throw new Error('createStretchModule is not available');
    }

    let capturedMemory = null;

    const config = {
      locateFile: (path) => {
        if (path.endsWith('.wasm') && wasmUrl) {
          return wasmUrl;
        }
        return path;
      },
      instantiateWasm: async (imports, successCallback) => {
        const result = await WebAssembly.instantiate(wasmBytes, imports);
        capturedMemory = result.instance.exports.e;
        successCallback(result.instance, result.module);
        return result.exports;
      }
    };

    const Module = await createStretchModule(config);

    this.module = Module;
    this.wasmMemory = capturedMemory;
    this.engine = Module._create_engine(sampleRate);
    this._allocBuffers(this.frames);
    if (typeof Module._set_semitones === 'function') {
      Module._set_semitones(this.engine, this.semitones);
    }
    this.ready = true;
    this.port.postMessage({ type: 'READY' });
  }

  _applyMidGain(inL, inR, frames) {
    const gain = this.midGain;
    for (let i = 0; i < frames; i++) {
      const l = inL[i];
      const r = inR[i];
      const mid = 0.5 * (l + r) * gain;
      const side = 0.5 * (l - r);
      this.tempInL[i] = mid + side;
      this.tempInR[i] = mid - side;
    }
  }

  process(inputs, outputs) {
    const input = inputs[0];
    const output = outputs[0];

    if (!input || input.length === 0 || !output || output.length === 0) return true;

    const inL = input[0];
    const inR = input[1] || input[0];
    const outL = output[0];
    const outR = output[1] || output[0];
    const frames = inL.length;

    const needMidProcess = Math.abs(this.midGain - 1.0) > 0.0001;
    const needPitchProcess = this.ready && this.engine && Math.abs(this.semitones) >= 0.001;

    if (!needMidProcess && !needPitchProcess) {
      outL.set(inL);
      if (output[1]) outR.set(inR);
      return true;
    }

    if (frames > this.tempInL.length) {
      this.tempInL = new Float32Array(frames);
      this.tempInR = new Float32Array(frames);
    }

    let srcL = inL;
    let srcR = inR;

    if (needMidProcess) {
      this._applyMidGain(inL, inR, frames);
      srcL = this.tempInL;
      srcR = this.tempInR;
    }

    if (!needPitchProcess) {
      outL.set(srcL);
      if (output[1]) outR.set(srcR);
      return true;
    }

    if (frames > this.frames) {
      this._allocBuffers(frames);
      if (needMidProcess) {
        this._applyMidGain(inL, inR, frames);
        srcL = this.tempInL;
        srcR = this.tempInR;
      }
    }

    const heapF32 = this._getHeapF32();
    heapF32.set(srcL, this.ptrInL >> 2);
    heapF32.set(srcR, this.ptrInR >> 2);

    this.module._process_audio(
      this.engine,
      this.ptrInL,
      this.ptrInR,
      this.ptrOutL,
      this.ptrOutR,
      frames
    );

    const updatedHeapF32 = this._getHeapF32();
    const resL = updatedHeapF32.subarray(this.ptrOutL >> 2, (this.ptrOutL >> 2) + frames);
    const resR = updatedHeapF32.subarray(this.ptrOutR >> 2, (this.ptrOutR >> 2) + frames);

    const headroom = 0.944;
    for (let i = 0; i < frames; i++) {
      const l = resL[i] * headroom;
      const r = resR[i] * headroom;
      outL[i] = l > 1.0 ? 1.0 : (l < -1.0 ? -1.0 : l);
      if (output[1]) {
        outR[i] = r > 1.0 ? 1.0 : (r < -1.0 ? -1.0 : r);
      }
    }

    return true;
  }
}

registerProcessor('hq-pitch-processor', HqPitchProcessor);