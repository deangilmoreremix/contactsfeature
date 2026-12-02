import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';

const getSession = vi.fn();
vi.mock('../lib/supabase', () => ({
  supabase: {
    auth: { getSession: (...a: unknown[]) => getSession(...a) },
    functions: { invoke: vi.fn() },
    from: vi.fn(),
  },
}));
vi.mock('../services/supabaseClient', () => ({ supabase: { auth: { getSession: (...a: unknown[]) => getSession(...a) } } }));

vi.mock('../hooks/useSDRPreferences', () => ({
  useSDRPreferences: () => ({ preferences: {}, apiPreferences: {}, savePreferences: vi.fn(), resetPreferences: vi.fn() }),
}));

import { callNetlify } from '../utils/authedFetch';
import { FollowUpSDRAgent } from '../components/sdr/FollowUpSDRAgent';
import { VoiceAgentPanel } from '../components/VoiceAgentPanel';

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('authenticated AI panel calls', () => {
  beforeEach(() => {
    getSession.mockResolvedValue({ data: { session: { access_token: 'tok_123' } } });
  });
  afterEach(() => vi.restoreAllMocks());

  it('callNetlify sends the Supabase access token', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({ ok: true }));
    await callNetlify('follow-up-sdr', { contactId: 'c1' });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/.netlify/functions/follow-up-sdr');
    expect((init as RequestInit).headers).toMatchObject({ Authorization: 'Bearer tok_123' });
  });

  it('callNetlify rejects when signed out', async () => {
    getSession.mockResolvedValue({ data: { session: null } });
    await expect(callNetlify('x', {})).rejects.toThrow(/sign in/i);
  });

  it('reports a missing function as "Backend not deployed"', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('<html></html>', { status: 404, headers: { 'Content-Type': 'text/html' } }));
    await expect(callNetlify('voice-agent', {})).rejects.toThrow(/Backend not deployed/);
  });

  it('surfaces the backend error message', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({ error: 'Contact not found' }, 404));
    await expect(callNetlify('follow-up-sdr', {})).rejects.toThrow('Contact not found');
  });

  it('FollowUpSDRAgent shows a real error banner and no fake result', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({ error: 'Follow-up generation failed' }, 500));
    render(<FollowUpSDRAgent contact={{ id: 'real-1', name: 'Real Person', company: 'Acme' } as any} />);
    fireEvent.click(screen.getAllByRole('button').find(b => !/settings/i.test(b.textContent || ''))!);
    await waitFor(() => expect(screen.getByText(/Follow-up generation failed/)).toBeTruthy());
  });

  it('VoiceAgentPanel tells the user when the backend is not deployed', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('Not Found', { status: 404, headers: { 'Content-Type': 'text/plain' } }));
    render(<VoiceAgentPanel />);
    const inputs = screen.getAllByRole('textbox');
    fireEvent.change(inputs[0]!, { target: { value: 'c1' } });
    fireEvent.change(inputs[1]!, { target: { value: 'Hello there' } });
    const btn = screen.getAllByRole('button').filter(b => !/settings/i.test(b.textContent || '')).pop();
    fireEvent.click(btn!);
    await waitFor(() => expect(screen.getByText(/Backend not deployed/)).toBeTruthy());
  });
});
