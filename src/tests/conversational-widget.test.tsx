import React from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';

const sendText = vi.fn();
const connect = vi.fn();
let handlers: Record<string, (...args: unknown[]) => void> = {};

vi.mock('../services/realtimeSession', () => ({
  isVoiceSupported: () => true,
  RealtimeSession: class {
    constructor(options: { handlers: Record<string, (...args: unknown[]) => void> }) {
      handlers = options.handlers;
    }
    connect = connect;
    getStatus = () => 'ready';
    sendText = sendText;
    isMicActive = () => false;
    startMic = vi.fn();
    stopMic = vi.fn();
    close = vi.fn();
  },
}));
vi.mock('../lib/supabase', () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: { user: { id: 'user-1' } } } }) } },
}));
vi.mock('../utils/authedFetch', () => ({ authedFetch: vi.fn() }));

import { ConversationalAIWidget } from '../components/ui/ConversationalAIWidget';
import { AiKeyRequiredError } from '../utils/aiKeyRequired';

describe('ConversationalAIWidget', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    connect.mockResolvedValue(undefined);
  });

  it('sends typed text to the realtime session and shows only what the model says', async () => {
    render(<ConversationalAIWidget isOpen onClose={() => undefined} />);
    fireEvent.change(screen.getByPlaceholderText(/ask me about your contacts/i), { target: { value: 'Analyze my contacts' } });
    fireEvent.click(screen.getByRole('button', { name: /send/i }));

    await waitFor(() => expect(sendText).toHaveBeenCalledWith('Analyze my contacts'));
    // No canned reply is shown before the model answers.
    expect(screen.queryByText(/i received your message/i)).toBeNull();
    expect(screen.queryByText(/i heard you say/i)).toBeNull();

    act(() => {
      handlers['onAssistantDelta']?.('r1', 'You have ');
      handlers['onAssistantDelta']?.('r1', '3 hot contacts.');
      handlers['onAssistantDone']?.('r1', 'You have 3 hot contacts.');
    });
    expect(await screen.findByText('You have 3 hot contacts.')).toBeTruthy();
  });

  it('shows tool activity from real tool calls', async () => {
    render(<ConversationalAIWidget isOpen onClose={() => undefined} />);
    fireEvent.change(screen.getByPlaceholderText(/ask me about your contacts/i), { target: { value: 'score them' } });
    fireEvent.click(screen.getByRole('button', { name: /send/i }));
    await waitFor(() => expect(sendText).toHaveBeenCalled());
    act(() => {
      handlers['onToolStart']?.('analyze_contact_profile', {});
      handlers['onToolResult']?.('analyze_contact_profile', { score: 82 });
    });
    expect(await screen.findByText(/running analyze contact profile/i)).toBeTruthy();
    expect(await screen.findByText(/analyze contact profile: \{"score":82\}/i)).toBeTruthy();
  });

  it('tells the user to add their key instead of inventing an answer', async () => {
    connect.mockRejectedValue(new AiKeyRequiredError());
    render(<ConversationalAIWidget isOpen onClose={() => undefined} />);
    fireEvent.change(screen.getByPlaceholderText(/ask me about your contacts/i), { target: { value: 'hello' } });
    fireEvent.click(screen.getByRole('button', { name: /send/i }));
    expect(await screen.findByText(/add your openai api key in settings/i)).toBeTruthy();
    expect(sendText).not.toHaveBeenCalled();
  });

  it('surfaces connection errors from the session', async () => {
    render(<ConversationalAIWidget isOpen onClose={() => undefined} />);
    fireEvent.change(screen.getByPlaceholderText(/ask me about your contacts/i), { target: { value: 'hi' } });
    fireEvent.click(screen.getByRole('button', { name: /send/i }));
    await waitFor(() => expect(sendText).toHaveBeenCalled());
    act(() => handlers['onError']?.('The voice connection failed.'));
    expect(await screen.findByText(/the voice connection failed/i)).toBeTruthy();
  });
});
