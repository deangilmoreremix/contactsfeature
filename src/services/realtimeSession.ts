/**
 * Realtime voice/text session against OpenAI's GA Realtime API.
 *
 * The OpenAI key never reaches the browser: `realtime-session` (a Netlify function that uses the
 * signed-in user's own key) mints a short-lived client secret, and the browser opens the WebSocket
 * with that secret as a subprotocol.
 *
 * Text and voice share one conversation. Typed messages ask for a text-only reply; microphone audio
 * is streamed as 24 kHz PCM16 and answered with audio plus a transcript. Tool calls are executed
 * in the browser once the model has finished the turn that requested them, then the result is
 * handed back and the model continues.
 */
import { authedFetch } from '../utils/authedFetch';
import {
  REALTIME_SAMPLE_RATE,
  base64ToBytes,
  buildSessionUpdate,
  bytesToBase64,
  floatToPcm16,
  isVoiceSupported,
  pcm16ToFloat,
  type RealtimeToolDefinition,
} from './realtimeProtocol';

export { REALTIME_SAMPLE_RATE, isVoiceSupported, type RealtimeToolDefinition };

const MIC_CHUNK_SAMPLES = 2400; // 100 ms
const READY_TIMEOUT_MS = 12000;
const MAX_TOOL_ROUNDS = 8;

export type RealtimeStatus = 'idle' | 'connecting' | 'ready' | 'closed' | 'error';

export type RealtimeHandlers = {
  onStatus?: (status: RealtimeStatus, detail?: string) => void;
  onUserTranscript?: (text: string) => void;
  onAssistantDelta?: (responseId: string, text: string) => void;
  onAssistantDone?: (responseId: string, text: string) => void;
  onToolStart?: (name: string, args: Record<string, unknown>) => void;
  onToolResult?: (name: string, result: unknown, error?: string) => void;
  onSpeaking?: (speaking: boolean) => void;
  onMicLevel?: (listening: boolean) => void;
  onError?: (message: string) => void;
};

export type SocketLike = {
  readyState: number;
  send: (data: string) => void;
  close: () => void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onclose: ((ev: unknown) => void) | null;
};

export type RealtimeOptions = {
  instructions: string;
  tools: RealtimeToolDefinition[];
  voice?: string;
  executeTool: (name: string, args: Record<string, unknown>) => Promise<unknown>;
  handlers?: RealtimeHandlers;
  /** Test seam: replaces the call to the realtime-session function. */
  fetchSecret?: () => Promise<{ clientSecret: string; model: string }>;
  /** Test seam: replaces `new WebSocket(...)`. */
  createSocket?: (url: string, protocols: string[]) => SocketLike;
};

const CAPTURE_WORKLET = `
class PcmCapture extends AudioWorkletProcessor {
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (channel && channel.length) this.port.postMessage(channel.slice(0));
    return true;
  }
}
registerProcessor('pcm-capture', PcmCapture);
`;

const defaultFetchSecret = async (): Promise<{ clientSecret: string; model: string }> => {
  const res = await authedFetch('/.netlify/functions/realtime-session', { method: 'POST', body: '{}' });
  if (!res.ok) {
    const detail = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(detail?.error || `Could not start a voice session (${res.status})`);
  }
  return (await res.json()) as { clientSecret: string; model: string };
};

const parseArguments = (raw: unknown): Record<string, unknown> => {
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

/* -------------------------------- session -------------------------------- */

type ServerEvent = {
  type?: string;
  delta?: string;
  text?: string;
  transcript?: string;
  response_id?: string;
  item?: { type?: string; name?: string; call_id?: string; arguments?: string };
  response?: { id?: string; status?: string; status_details?: { error?: { message?: string } } };
  error?: { message?: string; code?: string };
};

type ToolRun = { callId: string; output: string };

export class RealtimeSession {
  private socket: SocketLike | null = null;
  private status: RealtimeStatus = 'idle';
  private readonly options: RealtimeOptions;
  private pendingTools: Promise<ToolRun>[] = [];
  private toolRounds = 0;
  private lastModality: 'text' | 'audio' = 'text';
  private readyResolve: (() => void) | null = null;
  private readyReject: ((err: Error) => void) | null = null;

  private ctx: AudioContext | null = null;
  private micStream: MediaStream | null = null;
  private micNode: AudioWorkletNode | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private micSink: GainNode | null = null;
  private micBuffer: number[] = [];
  private nextPlayTime = 0;
  private playing = new Set<AudioBufferSourceNode>();

  constructor(options: RealtimeOptions) {
    this.options = options;
  }

  getStatus(): RealtimeStatus {
    return this.status;
  }

  isMicActive(): boolean {
    return this.micStream !== null;
  }

  private setStatus(status: RealtimeStatus, detail?: string): void {
    this.status = status;
    this.options.handlers?.onStatus?.(status, detail);
  }

  private fail(message: string): void {
    this.setStatus('error', message);
    this.options.handlers?.onError?.(message);
  }

  async connect(): Promise<void> {
    if (this.status === 'ready' || this.status === 'connecting') return;
    this.setStatus('connecting');

    let secret: { clientSecret: string; model: string };
    try {
      secret = await (this.options.fetchSecret ?? defaultFetchSecret)();
    } catch (err) {
      this.setStatus('error', err instanceof Error ? err.message : 'Could not start a voice session');
      throw err;
    }

    const url = `wss://api.openai.com/v1/realtime?model=${encodeURIComponent(secret.model)}`;
    const protocols = ['realtime', `openai-insecure-api-key.${secret.clientSecret}`];
    const socket = this.options.createSocket
      ? this.options.createSocket(url, protocols)
      : (new WebSocket(url, protocols) as unknown as SocketLike);
    this.socket = socket;

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.readyReject?.(new Error('The voice connection timed out.'));
      }, READY_TIMEOUT_MS);
      this.readyResolve = () => {
        clearTimeout(timer);
        resolve();
      };
      this.readyReject = (err) => {
        clearTimeout(timer);
        reject(err);
      };

      socket.onopen = () => this.send(buildSessionUpdate(this.options));
      socket.onmessage = (ev) => this.handleRaw(ev.data);
      socket.onerror = () => this.readyReject?.(new Error('The voice connection failed.'));
      socket.onclose = () => {
        this.stopPlayback();
        if (this.status !== 'error') this.setStatus('closed');
        this.readyReject?.(new Error('The voice connection closed.'));
      };
    }).catch((err: Error) => {
      this.fail(err.message);
      this.socket?.close();
      throw err;
    });
  }

  close(): void {
    this.stopMic();
    this.stopPlayback();
    const socket = this.socket;
    this.socket = null;
    socket?.close();
    void this.ctx?.close().catch(() => undefined);
    this.ctx = null;
    this.pendingTools = [];
    if (this.status !== 'error') this.setStatus('closed');
  }

  /** Sends a typed message and asks for a text-only reply. */
  sendText(text: string): void {
    const trimmed = text.trim();
    if (!trimmed) return;
    this.toolRounds = 0;
    this.lastModality = 'text';
    this.send({
      type: 'conversation.item.create',
      item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: trimmed }] },
    });
    this.send({ type: 'response.create', response: { output_modalities: ['text'] } });
  }

  /* ------------------------------ microphone ------------------------------ */

  async startMic(): Promise<void> {
    if (this.micStream) return;
    if (!isVoiceSupported()) throw new Error('Voice is not supported in this browser.');
    const ctx = this.ensureContext();
    if (ctx.state === 'suspended') await ctx.resume();

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    const blobUrl = URL.createObjectURL(new Blob([CAPTURE_WORKLET], { type: 'application/javascript' }));
    try {
      await ctx.audioWorklet.addModule(blobUrl);
    } catch (err) {
      stream.getTracks().forEach((track) => track.stop());
      throw err;
    } finally {
      URL.revokeObjectURL(blobUrl);
    }

    const source = ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(ctx, 'pcm-capture');
    const sink = ctx.createGain();
    sink.gain.value = 0; // keeps the worklet pulled without echoing the mic
    node.port.onmessage = (ev: MessageEvent) => this.onMicSamples(ev.data as Float32Array);
    source.connect(node);
    node.connect(sink);
    sink.connect(ctx.destination);

    this.micStream = stream;
    this.micSource = source;
    this.micNode = node;
    this.micSink = sink;
    this.options.handlers?.onMicLevel?.(true);
  }

  stopMic(): void {
    if (this.micNode) this.micNode.port.onmessage = null;
    this.micSource?.disconnect();
    this.micNode?.disconnect();
    this.micSink?.disconnect();
    this.micStream?.getTracks().forEach((track) => track.stop());
    const wasActive = this.micStream !== null;
    this.micStream = this.micSource = this.micNode = this.micSink = null;
    this.micBuffer = [];
    if (wasActive) this.options.handlers?.onMicLevel?.(false);
  }

  private onMicSamples(samples: Float32Array): void {
    for (let i = 0; i < samples.length; i += 1) this.micBuffer.push(samples[i] ?? 0);
    while (this.micBuffer.length >= MIC_CHUNK_SAMPLES) {
      const chunk = Float32Array.from(this.micBuffer.splice(0, MIC_CHUNK_SAMPLES));
      this.lastModality = 'audio';
      this.send({ type: 'input_audio_buffer.append', audio: bytesToBase64(new Uint8Array(floatToPcm16(chunk).buffer)) });
    }
  }

  /* ------------------------------- playback ------------------------------- */

  private ensureContext(): AudioContext {
    if (!this.ctx) this.ctx = new AudioContext({ sampleRate: REALTIME_SAMPLE_RATE });
    return this.ctx;
  }

  private playChunk(b64: string): void {
    if (typeof AudioContext === 'undefined') return;
    const ctx = this.ensureContext();
    const bytes = base64ToBytes(b64);
    const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 2));
    const floats = pcm16ToFloat(pcm);
    const buffer = ctx.createBuffer(1, floats.length, REALTIME_SAMPLE_RATE);
    buffer.copyToChannel(floats, 0);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    const startAt = Math.max(ctx.currentTime, this.nextPlayTime);
    source.start(startAt);
    this.nextPlayTime = startAt + buffer.duration;
    if (this.playing.size === 0) this.options.handlers?.onSpeaking?.(true);
    this.playing.add(source);
    source.onended = () => {
      this.playing.delete(source);
      if (this.playing.size === 0) this.options.handlers?.onSpeaking?.(false);
    };
  }

  private stopPlayback(): void {
    for (const source of this.playing) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        /* already stopped */
      }
    }
    const wasPlaying = this.playing.size > 0;
    this.playing.clear();
    this.nextPlayTime = 0;
    if (wasPlaying) this.options.handlers?.onSpeaking?.(false);
  }

  /* -------------------------------- events -------------------------------- */

  private send(message: unknown): void {
    if (this.socket && this.socket.readyState === 1) this.socket.send(JSON.stringify(message));
  }

  /** Public so tests can feed events without a socket. */
  handleRaw(data: unknown): void {
    let event: ServerEvent;
    try {
      event = JSON.parse(String(data)) as ServerEvent;
    } catch {
      return;
    }
    void this.handleEvent(event);
  }

  private async handleEvent(event: ServerEvent): Promise<void> {
    const handlers = this.options.handlers;
    switch (event.type) {
      case 'session.updated':
        this.setStatus('ready');
        this.readyResolve?.();
        break;

      case 'conversation.item.input_audio_transcription.completed':
        if (event.transcript?.trim()) handlers?.onUserTranscript?.(event.transcript.trim());
        break;

      case 'response.output_text.delta':
      case 'response.output_audio_transcript.delta':
        if (event.delta) handlers?.onAssistantDelta?.(event.response_id ?? '', event.delta);
        break;

      case 'response.output_text.done':
        handlers?.onAssistantDone?.(event.response_id ?? '', event.text ?? '');
        break;
      case 'response.output_audio_transcript.done':
        handlers?.onAssistantDone?.(event.response_id ?? '', event.transcript ?? '');
        break;

      case 'response.output_audio.delta':
        if (event.delta) this.playChunk(event.delta);
        break;

      case 'input_audio_buffer.speech_started':
        this.stopPlayback(); // the user barged in
        break;

      case 'response.output_item.done':
        // Arguments are only complete here (the `.added` event carries none).
        if (event.item?.type === 'function_call' && event.item.name && event.item.call_id) {
          this.pendingTools.push(this.runTool(event.item.name, event.item.call_id, event.item.arguments));
        }
        break;

      case 'response.done':
        await this.finishResponse(event);
        break;

      case 'error':
        this.fail(event.error?.message || 'The voice session reported an error.');
        break;

      default:
        break;
    }
  }

  private async runTool(name: string, callId: string, rawArgs: string | undefined): Promise<ToolRun> {
    const args = parseArguments(rawArgs);
    const handlers = this.options.handlers;
    handlers?.onToolStart?.(name, args);
    try {
      const result = await this.options.executeTool(name, args);
      handlers?.onToolResult?.(name, result);
      return { callId, output: JSON.stringify(result ?? null) };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'The function failed.';
      handlers?.onToolResult?.(name, null, message);
      return { callId, output: JSON.stringify({ error: message }) };
    }
  }

  private async finishResponse(event: ServerEvent): Promise<void> {
    const failed = event.response?.status === 'failed';
    if (failed) {
      this.fail(event.response?.status_details?.error?.message || 'The model could not finish its reply.');
    }

    const calls = this.pendingTools;
    this.pendingTools = [];
    if (!calls.length || failed) return;

    const runs = await Promise.all(calls);
    for (const run of runs) {
      this.send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: run.callId, output: run.output } });
    }
    this.toolRounds += 1;
    if (this.toolRounds > MAX_TOOL_ROUNDS) {
      this.fail('Stopped after too many function calls in one request.');
      return;
    }
    this.send({
      type: 'response.create',
      response: { output_modalities: [this.lastModality] },
    });
  }
}
