// Client-side voice recorder that produces a 16kHz mono WAV blob.
//
// Why WAV (not the browser's default webm)? Gemini's inline audio accepts
// wav/mp3/ogg/flac/aac/aiff but NOT webm, and OpenAI's transcription endpoint
// takes wav happily. Recording straight to 16kHz mono PCM keeps files small
// (~1.9MB/min) and works for both providers without any server-side ffmpeg.
//
// We capture via an AudioContext ScriptProcessor, request a 16kHz context, and
// if the browser ignores that (some do) we downsample the captured Float32 in
// JS before encoding. localhost is a secure context, so mic permission works.

const TARGET_RATE = 16000;
export const MAX_SECONDS = 300; // 5-minute cap per take

export interface RecorderHandle {
  stop: () => Promise<Blob>; // resolves with the finished WAV blob
  cancel: () => void; // discard, release mic
}

export interface RecorderCallbacks {
  onLevel?: (level: number) => void; // 0..1 rough input level for the meter
  onTick?: (seconds: number) => void; // elapsed whole seconds
  onAutoStop?: (blob: Blob) => void; // fired if the 5-min cap is hit
  onError?: (message: string) => void;
}

/** Begin recording. Returns a handle to stop (→ WAV blob) or cancel. */
export async function startRecording(cb: RecorderCallbacks = {}): Promise<RecorderHandle> {
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
    });
  } catch (e) {
    const name = (e as any)?.name || "";
    const msg =
      name === "NotAllowedError"
        ? "Microphone access was blocked. Allow it in your browser's site settings and try again."
        : name === "NotFoundError"
        ? "No microphone was found. Plug one in and try again."
        : "Couldn't start the microphone.";
    cb.onError?.(msg);
    throw new Error(msg);
  }

  const AudioCtx: typeof AudioContext =
    (window as any).AudioContext || (window as any).webkitAudioContext;
  // Ask for 16kHz; we downsample later if the browser overrides it.
  let ctx: AudioContext;
  try {
    ctx = new AudioCtx({ sampleRate: TARGET_RATE });
  } catch {
    ctx = new AudioCtx();
  }
  const sourceRate = ctx.sampleRate;
  const source = ctx.createMediaStreamSource(stream);
  const processor = ctx.createScriptProcessor(4096, 1, 1);

  const chunks: Float32Array[] = [];
  let totalFrames = 0;
  let stopped = false;
  let lastTick = -1;
  const startedAt = ctx.currentTime;

  processor.onaudioprocess = (ev: AudioProcessingEvent) => {
    if (stopped) return;
    const input = ev.inputBuffer.getChannelData(0);
    chunks.push(new Float32Array(input));
    totalFrames += input.length;

    // Rough RMS level for the meter.
    if (cb.onLevel) {
      let sum = 0;
      for (let i = 0; i < input.length; i++) sum += input[i] * input[i];
      cb.onLevel(Math.min(1, Math.sqrt(sum / input.length) * 4));
    }

    const elapsed = ctx.currentTime - startedAt;
    const whole = Math.floor(elapsed);
    if (whole !== lastTick) {
      lastTick = whole;
      cb.onTick?.(whole);
    }
    if (elapsed >= MAX_SECONDS) {
      const blob = finish();
      cb.onAutoStop?.(blob);
    }
  };

  source.connect(processor);
  processor.connect(ctx.destination);

  const cleanup = () => {
    stopped = true;
    try {
      processor.disconnect();
      source.disconnect();
    } catch {
      /* ignore */
    }
    stream.getTracks().forEach((t) => t.stop());
    ctx.close().catch(() => {});
  };

  const finish = (): Blob => {
    if (stopped) return new Blob();
    cleanup();
    const merged = mergeFloat32(chunks, totalFrames);
    const resampled = sourceRate === TARGET_RATE ? merged : downsample(merged, sourceRate, TARGET_RATE);
    return encodeWav(resampled, TARGET_RATE);
  };

  return {
    stop: async () => finish(),
    cancel: () => cleanup(),
  };
}

function mergeFloat32(chunks: Float32Array[], total: number): Float32Array {
  const out = new Float32Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

/** Linear-interpolation downsample from `fromRate` to `toRate`. */
function downsample(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (toRate >= fromRate) return input;
  const ratio = fromRate / toRate;
  const newLen = Math.round(input.length / ratio);
  const out = new Float32Array(newLen);
  for (let i = 0; i < newLen; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const i1 = Math.min(i0 + 1, input.length - 1);
    const frac = pos - i0;
    out[i] = input[i0] * (1 - frac) + input[i1] * frac;
  }
  return out;
}

/** Encode Float32 PCM (-1..1) into a 16-bit mono WAV blob (RIFF header). */
export function encodeWav(samples: Float32Array, sampleRate: number): Blob {
  const numFrames = samples.length;
  const bytesPerSample = 2;
  const blockAlign = bytesPerSample; // mono
  const byteRate = sampleRate * blockAlign;
  const dataSize = numFrames * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true); // fmt chunk size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 8 * bytesPerSample, true); // bits per sample
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    let s = Math.max(-1, Math.min(1, samples[i]));
    s = s < 0 ? s * 0x8000 : s * 0x7fff;
    view.setInt16(offset, s, true);
    offset += 2;
  }
  return new Blob([view], { type: "audio/wav" });
}

/** Base64-encode a blob's bytes (no data: prefix) for JSON transport. */
export async function blobToBase64(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

export function formatClock(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}
