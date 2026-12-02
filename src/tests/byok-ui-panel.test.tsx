/**
 * BYOK UI: ApiKeysPanel lists status, saves + clears the input, never keeps the key anywhere in the browser,
 * surfaces server validation errors and removes keys with confirmation.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ApiKeysPanel } from '../components/settings/ApiKeysPanel';
import { okJson, errJson } from './netlifyTestUtils';

vi.mock('../lib/supabase', async () => (await import('./netlifyTestUtils')).signedInSupabaseModule());

const SECRET = 'sk-test-SECRET-1234567890abcd';
const mockFetch = vi.fn();
global.fetch = mockFetch;

const bodies = () => mockFetch.mock.calls.map(([, init]) => JSON.parse((init as RequestInit).body as string));

describe('ApiKeysPanel', () => {
  beforeEach(() => {
    mockFetch.mockReset();
    localStorage.clear();
    sessionStorage.clear();
  });

  it('lists connection status per provider', async () => {
    mockFetch.mockResolvedValueOnce(okJson({ keys: [{ provider: 'openai', hint: 'abcd', updated_at: '2026-01-01' }] }));
    render(<ApiKeysPanel />);
    expect(await screen.findByTestId('status-openai')).toHaveTextContent('Connected …abcd');
    expect(screen.getByTestId('status-elevenlabs')).toHaveTextContent('Not set');
    expect(screen.getByText(/never shown again/i)).toBeInTheDocument();
    expect(mockFetch.mock.calls[0]![0]).toBe('/.netlify/functions/api-keys');
    expect(bodies()[0]).toEqual({ action: 'list' });
  });

  it('saves, clears the input and never stores or renders the key', async () => {
    mockFetch
      .mockResolvedValueOnce(okJson({ keys: [] }))
      .mockResolvedValueOnce(okJson({ saved: true, key: { provider: 'openai', hint: 'abcd' } }))
      .mockResolvedValueOnce(okJson({ keys: [{ provider: 'openai', hint: 'abcd' }] }));
    const { container } = render(<ApiKeysPanel />);
    const input = (await screen.findByLabelText('OpenAI API key')) as HTMLInputElement;
    expect(input.type).toBe('password');
    expect(input.autocomplete).toBe('off');

    fireEvent.change(input, { target: { value: SECRET } });
    fireEvent.click(screen.getAllByText('Save & verify')[0]!);

    await waitFor(() => expect(screen.getByTestId('status-openai')).toHaveTextContent('Connected …abcd'));
    expect(bodies()[1]).toEqual({ action: 'save', provider: 'openai', apiKey: SECRET });
    expect((screen.getByLabelText('Replace OpenAI key') as HTMLInputElement).value).toBe('');
    expect(container.innerHTML).not.toContain(SECRET);
    expect(document.body.innerHTML).not.toContain(SECRET);
    expect(JSON.stringify({ ...localStorage })).not.toContain(SECRET);
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it('shows the server validation error and still clears the input', async () => {
    mockFetch
      .mockResolvedValueOnce(okJson({ keys: [] }))
      .mockResolvedValueOnce(errJson('OpenAI rejected this key.', 422));
    render(<ApiKeysPanel />);
    const input = (await screen.findByLabelText('OpenAI API key')) as HTMLInputElement;
    fireEvent.change(input, { target: { value: SECRET } });
    fireEvent.click(screen.getAllByText('Save & verify')[0]!);

    const alert = await screen.findByText('OpenAI rejected this key.');
    expect(alert.closest('[role="alert"]')).not.toBeNull();
    expect(input.value).toBe('');
    expect(document.body.innerHTML).not.toContain(SECRET);
    expect(screen.getByTestId('status-openai')).toHaveTextContent('Not set');
  });

  it('toggles show/hide on the input', async () => {
    mockFetch.mockResolvedValueOnce(okJson({ keys: [] }));
    render(<ApiKeysPanel />);
    const input = (await screen.findByLabelText('OpenAI API key')) as HTMLInputElement;
    fireEvent.click(screen.getAllByLabelText('Show key')[0]!);
    expect(input.type).toBe('text');
  });

  it('tests a saved key', async () => {
    mockFetch
      .mockResolvedValueOnce(okJson({ keys: [{ provider: 'openai', hint: 'abcd' }] }))
      .mockResolvedValueOnce(okJson({ ok: true, message: 'Key works.' }));
    render(<ApiKeysPanel />);
    await screen.findByText('Connected …abcd');
    fireEvent.click(screen.getByText('Test'));
    expect(await screen.findByText('Key works.')).toBeInTheDocument();
    expect(bodies()[1]).toEqual({ action: 'test', provider: 'openai' });
  });

  it('removes a key only after confirmation', async () => {
    mockFetch
      .mockResolvedValueOnce(okJson({ keys: [{ provider: 'openai', hint: 'abcd' }] }))
      .mockResolvedValueOnce(okJson({ deleted: true }))
      .mockResolvedValueOnce(okJson({ keys: [] }));
    render(<ApiKeysPanel />);
    await screen.findByText('Connected …abcd');
    fireEvent.click(screen.getByText('Remove'));
    expect(mockFetch).toHaveBeenCalledTimes(1); // nothing deleted yet
    fireEvent.click(screen.getByText('Confirm remove'));
    await waitFor(() => expect(screen.getByTestId('status-openai')).toHaveTextContent('Not set'));
    expect(bodies()[1]).toEqual({ action: 'delete', provider: 'openai' });
  });
});
