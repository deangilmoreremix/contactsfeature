import { describe, expect, it, vi, beforeEach } from 'vitest';

vi.mock('../utils/authedFetch', () => ({ authedFetch: vi.fn() }));

import {
  REALTIME_SAMPLE_RATE,
  base64ToBytes,
  buildSessionUpdate,
  bytesToBase64,
  floatToPcm16,
  pcm16ToFloat,
} from '../services/realtimeProtocol';
import { RealtimeSession, type SocketLike, type RealtimeHandlers } from '../services/realtimeSession';

describe('realtime protocol helpers', () => {
  it('round-trips PCM16 audio within quantization error', () => {
    const input = Float32Array.from([0, 0.5, -0.5, 1, -1, 0.123]);
    const out = pcm16ToFloat(floatToPcm16(input));
    input.forEach((v, i) => expect(out[i]).toBeCloseTo(v, 3));
  });

  it('clamps out-of-range samples instead of wrapping', () => {
    const pcm = floatToPcm16(Float32Array.from([2, -2]));
    expect(pcm[0]).toBe(32767);
    expect(pcm[1]).toBe(-32768);
  });

  it('round-trips base64 including large buffers', () => {
    const bytes = Uint8Array.from({ length: 100_000 }, (_, i) => i % 251);
    expect(Array.from(base64ToBytes(bytesToBase64(bytes)))).toEqual(Array.from(bytes));
  });

  it('builds the GA session shape (not the removed beta fields)', () => {
    const update = buildSessionUpdate({ instructions: 'hi', tools: [], voice: 'marin' });
    expect(update.type).toBe('session.update');
    expect(update.session.type).toBe('realtime');
    expect(update.session.output_modalities).toEqual(['audio']);
    expect(update.session.audio.input.format).toEqual({ type: 'audio/pcm', rate: REALTIME_SAMPLE_RATE });
    expect(update.session.audio.output.voice).toBe('marin');
    expect(update.session.audio.input.turn_detection).toEqual({ type: 'server_vad' });
    const raw = JSON.stringify(update);
    expect(raw).not.toContain('"modalities"');
    expect(raw).not.toContain('input_audio_format');
    expect(raw).not.toContain('max_response_output_tokens');
  });
});

class FakeSocket implements SocketLike {
  readyState = 1;
  sent: Array<Record<string, unknown>> = [];
  onopen: SocketLike['onopen'] = null;
  onmessage: SocketLike['onmessage'] = null;
  onerror: SocketLike['onerror'] = null;
  onclose: SocketLike['onclose'] = null;
  constructor(public url: string, public protocols: string[]) {}
  send(data: string) {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }
  close() {
    this.onclose?.({});
  }
  emit(event: Record<string, unknown>) {
    this.onmessage?.({ data: JSON.stringify(event) });
  }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const setup = (executeTool = vi.fn(async () => ({ ok: true })), handlers: RealtimeHandlers = {}) => {
  let socket!: FakeSocket;
  const session = new RealtimeSession({
    instructions: 'be helpful',
    tools: [{ type: 'function', name: 'lookup', description: 'd', parameters: { type: 'object', properties: {} } }],
    executeTool,
    handlers,
    fetchSecret: async () => ({ clientSecret: 'ek_test', model: 'gpt-realtime' }),
    createSocket: (url, protocols) => {
      socket = new FakeSocket(url, protocols);
      return socket;
    },
  });
  return { session, executeTool, getSocket: () => socket };
};

const connected = async (executeTool?: ReturnType<typeof vi.fn>, handlers?: RealtimeHandlers) => {
  const ctx = setup(executeTool as never, handlers);
  const connecting = ctx.session.connect();
  await flush();
  ctx.getSocket().onopen?.({});
  ctx.getSocket().emit({ type: 'session.updated' });
  await connecting;
  return ctx;
};

describe('RealtimeSession', () => {
  beforeEach(() => vi.clearAllMocks());

  it('connects with the GA subprotocols and sends the session config on open', async () => {
    const { session, getSocket } = await connected();
    const socket = getSocket();
    expect(socket.url).toBe('wss://api.openai.com/v1/realtime?model=gpt-realtime');
    expect(socket.protocols).toEqual(['realtime', 'openai-insecure-api-key.ek_test']);
    expect(socket.protocols.join(',')).not.toContain('openai-beta');
    expect(socket.sent[0]).toMatchObject({ type: 'session.update', session: { type: 'realtime', instructions: 'be helpful' } });
    expect(session.getStatus()).toBe('ready');
  });

  it('asks for a text-only reply to typed messages and streams the answer', async () => {
    const onDelta = vi.fn();
    const onDone = vi.fn();
    const { session, getSocket } = await connected(undefined, { onAssistantDelta: onDelta, onAssistantDone: onDone });
    session.sendText('  hello there  ');
    const sent = getSocket().sent;
    expect(sent[1]).toMatchObject({
      type: 'conversation.item.create',
      item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hello there' }] },
    });
    expect(sent[2]).toEqual({ type: 'response.create', response: { output_modalities: ['text'] } });

    getSocket().emit({ type: 'response.output_text.delta', response_id: 'r1', delta: 'Hi' });
    getSocket().emit({ type: 'response.output_audio_transcript.delta', response_id: 'r2', delta: ' there' });
    getSocket().emit({ type: 'response.output_text.done', response_id: 'r1', text: 'Hi!' });
    expect(onDelta).toHaveBeenCalledWith('r1', 'Hi');
    expect(onDelta).toHaveBeenCalledWith('r2', ' there');
    expect(onDone).toHaveBeenCalledWith('r1', 'Hi!');
  });

  it('shows what the user said when speaking', async () => {
    const onUser = vi.fn();
    const { getSocket } = await connected(undefined, { onUserTranscript: onUser });
    getSocket().emit({ type: 'conversation.item.input_audio_transcription.completed', transcript: ' call Jordan ' });
    expect(onUser).toHaveBeenCalledWith('call Jordan');
  });

  it('runs a tool once the response is done, using the finished arguments', async () => {
    const executeTool = vi.fn(async () => ({ name: 'Jordan Lee' }));
    const { getSocket } = await connected(executeTool);
    const socket = getSocket();
    socket.sent.length = 0;

    // `.added` carries no arguments yet: it must not trigger anything.
    socket.emit({ type: 'response.output_item.added', item: { type: 'function_call', name: 'lookup', call_id: 'c1', arguments: '' } });
    socket.emit({ type: 'response.output_item.done', item: { type: 'function_call', name: 'lookup', call_id: 'c1', arguments: '{"name":"Jordan"}' } });
    await flush();
    expect(socket.sent).toHaveLength(0); // nothing is sent mid-response

    socket.emit({ type: 'response.done', response: { id: 'r1', status: 'completed' } });
    await flush();

    expect(executeTool).toHaveBeenCalledTimes(1);
    expect(executeTool).toHaveBeenCalledWith('lookup', { name: 'Jordan' });
    expect(socket.sent[0]).toEqual({
      type: 'conversation.item.create',
      item: { type: 'function_call_output', call_id: 'c1', output: JSON.stringify({ name: 'Jordan Lee' }) },
    });
    expect(socket.sent[1]).toEqual({ type: 'response.create', response: { output_modalities: ['text'] } });
  });

  it('hands a tool failure back to the model instead of crashing', async () => {
    const executeTool = vi.fn(async () => {
      throw new Error('contact not found');
    });
    const onResult = vi.fn();
    const { getSocket } = await connected(executeTool, { onToolResult: onResult });
    const socket = getSocket();
    socket.sent.length = 0;
    socket.emit({ type: 'response.output_item.done', item: { type: 'function_call', name: 'lookup', call_id: 'c9', arguments: 'not json' } });
    socket.emit({ type: 'response.done', response: { status: 'completed' } });
    await flush();
    expect(executeTool).toHaveBeenCalledWith('lookup', {}); // malformed arguments become {}
    expect(onResult).toHaveBeenCalledWith('lookup', null, 'contact not found');
    expect(socket.sent[0]).toMatchObject({ item: { call_id: 'c9', output: JSON.stringify({ error: 'contact not found' }) } });
    expect(socket.sent[1]).toMatchObject({ type: 'response.create' });
  });

  it('stops a runaway tool loop', async () => {
    const onError = vi.fn();
    const { session, getSocket } = await connected(undefined, { onError });
    const socket = getSocket();
    session.sendText('go');
    for (let i = 0; i < 12; i += 1) {
      socket.emit({ type: 'response.output_item.done', item: { type: 'function_call', name: 'lookup', call_id: `c${i}`, arguments: '{}' } });
      socket.emit({ type: 'response.done', response: { status: 'completed' } });
      await flush();
    }
    expect(onError).toHaveBeenCalledWith(expect.stringContaining('too many function calls'));
    const creates = socket.sent.filter((m) => m['type'] === 'response.create').length;
    expect(creates).toBeLessThanOrEqual(10);
  });

  it('reports a failed response and server errors', async () => {
    const onError = vi.fn();
    const { getSocket } = await connected(undefined, { onError });
    getSocket().emit({ type: 'response.done', response: { status: 'failed', status_details: { error: { message: 'quota exceeded' } } } });
    getSocket().emit({ type: 'error', error: { message: 'bad request' } });
    expect(onError).toHaveBeenCalledWith('quota exceeded');
    expect(onError).toHaveBeenCalledWith('bad request');
  });

  it('fails the connection when the secret cannot be minted', async () => {
    const onStatus = vi.fn();
    const session = new RealtimeSession({
      instructions: '',
      tools: [],
      executeTool: async () => null,
      handlers: { onStatus },
      fetchSecret: async () => {
        throw new Error('Add your OpenAI API key');
      },
    });
    await expect(session.connect()).rejects.toThrow('Add your OpenAI API key');
    expect(onStatus).toHaveBeenLastCalledWith('error', 'Add your OpenAI API key');
  });
});
