import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Send, MessageCircle, X, Loader2, Sparkles, Brain, Mic, MicOff, Wrench, Volume2 } from 'lucide-react';
import { ModernButton } from '../ui/ModernButton';
import { useRealtimeAssistant } from '../../hooks/useRealtimeAssistant';
import { supabase } from '../../lib/supabase';

interface ConversationalAIWidgetProps {
  isOpen: boolean;
  onClose: () => void;
  context?: {
    /** Optional: the signed-in user is read from the session when omitted. */
    userId?: string;
    currentPage?: string;
    selectedContacts?: string[];
  };
}

const SUGGESTIONS = ['Analyze my contacts', 'Find similar contacts', 'Generate a follow-up email', 'What should I do next?'];

export const ConversationalAIWidget: React.FC<ConversationalAIWidgetProps> = ({ isOpen, onClose, context }) => {
  const [inputValue, setInputValue] = useState('');
  const [userId, setUserId] = useState(context?.userId ?? '');
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (context?.userId) {
      setUserId(context.userId);
      return;
    }
    void supabase.auth.getSession().then(({ data }) => setUserId(data.session?.user.id ?? ''));
  }, [context?.userId]);

  const contextNote = useMemo(() => {
    const parts: string[] = [];
    if (context?.currentPage) parts.push(`The user is on the ${context.currentPage} page.`);
    if (context?.selectedContacts?.length) {
      parts.push(`Contact IDs currently selected: ${context.selectedContacts.join(', ')}.`);
    }
    return parts.join(' ');
  }, [context?.currentPage, context?.selectedContacts]);

  const { messages, busy, micOn, speaking, voiceSupported, sendText, toggleMic, close } = useRealtimeAssistant({
    userId: userId || 'anonymous',
    contextNote,
  });

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView?.({ behavior: 'smooth' });
  }, [messages]);

  useEffect(() => {
    if (isOpen) inputRef.current?.focus();
  }, [isOpen]);

  const handleClose = () => {
    close();
    onClose();
  };

  const handleSend = () => {
    const text = inputValue.trim();
    if (!text || busy) return;
    setInputValue('');
    void sendText(text);
  };

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 bg-black/90 backdrop-blur-sm z-50 flex items-center justify-center p-4 animate-fade-in"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div
        role="dialog"
        aria-label="AI Assistant"
        className="bg-white rounded-2xl w-full max-w-md h-[600px] overflow-hidden flex flex-col animate-slide-in shadow-2xl text-gray-900"
      >
        <div className="flex items-center justify-between p-6 border-b border-gray-200 bg-gradient-to-r from-blue-50 to-purple-50">
          <div className="flex items-center space-x-4">
            <div className="p-3 bg-gradient-to-r from-blue-500 to-purple-600 rounded-xl text-white">
              <Brain className="w-6 h-6" />
            </div>
            <div>
              <h2 className="text-2xl font-bold text-gray-900 flex items-center">
                AI Assistant
                <Sparkles className="w-5 h-5 ml-2 text-yellow-500" />
              </h2>
              <p className="text-gray-600">Type or talk — runs on your own OpenAI key</p>
            </div>
          </div>
          <button
            onClick={handleClose}
            aria-label="Close assistant"
            className="p-2 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded-lg transition-colors"
          >
            <X className="w-6 h-6" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {messages.length === 0 && (
            <div className="text-center text-gray-500 py-8">
              <MessageCircle className="w-12 h-12 mx-auto mb-4 text-gray-300" />
              <p className="text-sm">Ask me anything about your contacts.</p>
              <p className="text-xs mt-2">
                {voiceSupported ? 'Use the microphone to speak, or type below.' : 'Voice is not supported in this browser; type below.'}
              </p>
            </div>
          )}

          {messages.map((message) =>
            message.role === 'tool' ? (
              <div key={message.id} className="flex justify-center">
                <div className="flex items-center space-x-2 text-xs text-gray-500 bg-gray-50 border border-gray-200 rounded-full px-3 py-1">
                  <Wrench className="w-3 h-3" />
                  <span>{message.content}</span>
                </div>
              </div>
            ) : (
              <div key={message.id} className={`flex ${message.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                <div
                  className={`max-w-[80%] rounded-2xl px-4 py-3 ${
                    message.role === 'user' ? 'bg-blue-500 text-white' : 'bg-gray-100 text-gray-900'
                  }`}
                >
                  <p className="text-sm whitespace-pre-wrap">{message.content}</p>
                </div>
              </div>
            ),
          )}

          {busy && (
            <div className="flex justify-start">
              <div className="bg-gray-100 rounded-2xl px-4 py-3 flex items-center space-x-2">
                <Loader2 className="w-4 h-4 animate-spin" />
                <span className="text-sm text-gray-600">Thinking…</span>
              </div>
            </div>
          )}

          {micOn && (
            <div className="flex justify-center">
              <div className="bg-red-50 border border-red-200 rounded-2xl px-4 py-3 flex items-center space-x-2">
                <div className="w-3 h-3 bg-red-500 rounded-full animate-pulse" />
                <span className="text-sm text-red-700 font-medium">Listening…</span>
              </div>
            </div>
          )}

          {speaking && (
            <div className="flex justify-center">
              <div className="bg-blue-50 border border-blue-200 rounded-2xl px-4 py-2 flex items-center space-x-2">
                <Volume2 className="w-4 h-4 text-blue-600" />
                <span className="text-sm text-blue-700">Speaking…</span>
              </div>
            </div>
          )}

          <div ref={messagesEndRef} />
        </div>

        <div className="p-4 border-t border-gray-200 bg-gray-50 rounded-b-2xl">
          <div className="flex space-x-2">
            <input
              ref={inputRef}
              type="text"
              value={inputValue}
              onChange={(e) => setInputValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  handleSend();
                }
              }}
              placeholder="Ask me about your contacts..."
              className="flex-1 px-3 py-2 bg-white border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
              disabled={busy}
            />

            <button
              onClick={() => void toggleMic()}
              disabled={!voiceSupported}
              aria-label={micOn ? 'Stop listening' : 'Start voice'}
              className={`p-2 rounded-lg transition-colors disabled:opacity-40 ${
                micOn ? 'bg-red-500 text-white animate-pulse' : 'bg-gray-200 text-gray-600 hover:bg-gray-300'
              }`}
              title={voiceSupported ? (micOn ? 'Stop listening' : 'Talk to the assistant') : 'Voice is not supported in this browser'}
            >
              {micOn ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
            </button>

            <ModernButton
              onClick={handleSend}
              disabled={!inputValue.trim() || busy}
              loading={busy}
              className="flex items-center space-x-2"
            >
              <Send className="w-4 h-4" />
              <span>Send</span>
            </ModernButton>
          </div>

          <div className="flex flex-wrap gap-1 mt-2">
            {SUGGESTIONS.map((suggestion) => (
              <button
                key={suggestion}
                onClick={() => {
                  setInputValue(suggestion);
                  inputRef.current?.focus();
                }}
                className="text-xs bg-white text-gray-600 px-2 py-1 rounded border hover:bg-gray-50 transition-colors"
                disabled={busy}
              >
                {suggestion}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
