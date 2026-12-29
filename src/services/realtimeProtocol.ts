/**
 * Pure helpers for the GA Realtime API: PCM conversion, base64, and the session configuration.
 * No browser or network imports, so they can be unit-tested and reused from scripts.
 */

export const REALTIME_SAMPLE_RATE = 24000;

export type RealtimeToolDefinition = {
  type: 'function';
  name: string;
  description: string;
  parameters: Record<string, unknown>;
};

export const floatToPcm16 = (input: Float32Array): Int16Array => {
  const out = new Int16Array(input.length);
  for (let i = 0; i < input.length; i += 1) {
    const sample = Math.max(-1, Math.min(1, input[i] ?? 0));
    out[i] = sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff);
  }
  return out;
};

export const pcm16ToFloat = (input: Int16Array): Float32Array<ArrayBuffer> => {
  const out = new Float32Array(input.length);
  for (let i = 0; i < input.length; i += 1) {
    const sample = input[i] ?? 0;
    out[i] = sample < 0 ? sample / 0x8000 : sample / 0x7fff;
  }
  return out;
};

export const bytesToBase64 = (bytes: Uint8Array): string => {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
};

export const base64ToBytes = (b64: string): Uint8Array => {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
};

export const buildSessionUpdate = (options: { instructions: string; tools: RealtimeToolDefinition[]; voice?: string }) => ({
  type: 'session.update',
  session: {
    type: 'realtime',
    instructions: options.instructions,
    output_modalities: ['audio'],
    audio: {
      input: {
        format: { type: 'audio/pcm', rate: REALTIME_SAMPLE_RATE },
        transcription: { model: 'gpt-4o-mini-transcribe' },
        turn_detection: { type: 'server_vad' },
      },
      output: {
        format: { type: 'audio/pcm', rate: REALTIME_SAMPLE_RATE },
        voice: options.voice || 'alloy',
      },
    },
    tools: options.tools,
    tool_choice: 'auto',
  },
});

export const isVoiceSupported = (): boolean =>
  typeof navigator !== 'undefined' &&
  !!navigator.mediaDevices?.getUserMedia &&
  typeof AudioContext !== 'undefined' &&
  typeof AudioWorkletNode !== 'undefined';

