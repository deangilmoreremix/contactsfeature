import { useCallback, useEffect, useRef, useState } from 'react';
import { conversationalAIService } from '../services/conversational-ai.service';
import { RealtimeSession, isVoiceSupported, type RealtimeStatus } from '../services/realtimeSession';
import { AiKeyRequiredError } from '../utils/aiKeyRequired';

export type AssistantMessage = {
  id: string;
  role: 'user' | 'assistant' | 'tool';
  content: string;
  pending?: boolean;
};

type Options = {
  userId: string;
  /** Extra facts about what the user is looking at (selected contacts, page). */
  contextNote?: string;
};

const summarize = (value: unknown): string => {
  if (value === null || value === undefined) return 'done';
  if (typeof value === 'string') return value.slice(0, 200);
  try {
    return JSON.stringify(value).slice(0, 200);
  } catch {
    return 'done';
  }
};

/**
 * Drives the AI Assistant: a real OpenAI Realtime session (typed or spoken) whose tool calls run the
 * CRM functions. Nothing here is simulated — if the user has no OpenAI key or the connection fails,
 * the error is shown instead of a canned reply.
 */
export function useRealtimeAssistant({ userId, contextNote }: Options) {
  const [messages, setMessages] = useState<AssistantMessage[]>([]);
  const [status, setStatus] = useState<RealtimeStatus>('idle');
  const [busy, setBusy] = useState(false);
  const [micOn, setMicOn] = useState(false);
  const [speaking, setSpeaking] = useState(false);

  const sessionRef = useRef<RealtimeSession | null>(null);
  const connectingRef = useRef<Promise<RealtimeSession> | null>(null);
  const conversationId = useRef(`conv_${Date.now()}`).current;
  const idCounter = useRef(0);
  const nextId = (prefix: string) => `${prefix}_${Date.now()}_${(idCounter.current += 1)}`;

  const pushMessage = useCallback((message: AssistantMessage) => {
    setMessages((prev) => [...prev, message]);
  }, []);

  const pushError = useCallback(
    (text: string) => {
      setBusy(false);
      pushMessage({ id: nextId('err'), role: 'assistant', content: `⚠️ ${text}` });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pushMessage],
  );

  const upsertAssistant = useCallback((responseId: string, update: (current: string) => string, pending: boolean) => {
    const id = `a_${responseId || 'current'}`;
    setMessages((prev) => {
      const at = prev.findIndex((m) => m.id === id);
      if (at === -1) return [...prev, { id, role: 'assistant', content: update(''), pending }];
      const next = prev.slice();
      next[at] = { ...next[at]!, content: update(next[at]!.content), pending };
      return next;
    });
  }, []);

  const ensureSession = useCallback(async (): Promise<RealtimeSession> => {
    if (sessionRef.current && sessionRef.current.getStatus() === 'ready') return sessionRef.current;
    if (connectingRef.current) return connectingRef.current;

    if (!conversationalAIService.getConversationHistory(conversationId).length) {
      conversationalAIService.startConversation(userId, conversationId);
    }

    const session = new RealtimeSession({
      instructions: [conversationalAIService.getInstructions(), contextNote].filter(Boolean).join('\n\n'),
      tools: conversationalAIService.getToolDefinitions(),
      voice: conversationalAIService.getVoice(),
      executeTool: (name, args) => conversationalAIService.executeTool(conversationId, name, args),
      handlers: {
        onStatus: (next) => setStatus(next),
        onUserTranscript: (text) => pushMessage({ id: nextId('u'), role: 'user', content: `🎤 ${text}` }),
        onAssistantDelta: (responseId, delta) => {
          setBusy(true);
          upsertAssistant(responseId, (current) => current + delta, true);
        },
        onAssistantDone: (responseId, text) => {
          upsertAssistant(responseId, (current) => text || current, false);
          setBusy(false);
        },
        onToolStart: (name) => pushMessage({ id: nextId('t'), role: 'tool', content: `Running ${name.replace(/_/g, ' ')}…` }),
        onToolResult: (name, result, error) =>
          pushMessage({
            id: nextId('t'),
            role: 'tool',
            content: error ? `${name.replace(/_/g, ' ')} failed: ${error}` : `${name.replace(/_/g, ' ')}: ${summarize(result)}`,
          }),
        onSpeaking: setSpeaking,
        onMicLevel: setMicOn,
        onError: (message) => pushError(message),
      },
    });

    const connecting = session
      .connect()
      .then(() => {
        sessionRef.current = session;
        return session;
      })
      .finally(() => {
        connectingRef.current = null;
      });
    connectingRef.current = connecting;
    return connecting;
  }, [contextNote, conversationId, pushError, pushMessage, upsertAssistant, userId]);

  const explain = useCallback(
    (err: unknown) => {
      if (err instanceof AiKeyRequiredError) {
        pushError('Add your OpenAI API key in Settings → AI Settings to use the assistant.');
      } else {
        pushError(err instanceof Error ? err.message : 'Something went wrong starting the assistant.');
      }
    },
    [pushError],
  );

  const sendText = useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      pushMessage({ id: nextId('u'), role: 'user', content: trimmed });
      setBusy(true);
      try {
        const session = await ensureSession();
        session.sendText(trimmed);
      } catch (err) {
        explain(err);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ensureSession, explain, pushMessage],
  );

  const toggleMic = useCallback(async () => {
    try {
      const session = await ensureSession();
      if (session.isMicActive()) session.stopMic();
      else await session.startMic();
    } catch (err) {
      explain(err);
    }
  }, [ensureSession, explain]);

  const close = useCallback(() => {
    sessionRef.current?.close();
    sessionRef.current = null;
    setMicOn(false);
    setSpeaking(false);
    setBusy(false);
  }, []);

  useEffect(() => () => sessionRef.current?.close(), []);

  return { messages, status, busy, micOn, speaking, voiceSupported: isVoiceSupported(), sendText, toggleMic, close };
}
