/**
 * BYOK UI: a 402 NO_API_KEY from any AI endpoint renders the add-key banner (instead of a generic error),
 * the banner opens the keys panel, and demo / signed-out flows never call api-keys.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { VoiceAgentPanel } from '../components/VoiceAgentPanel';
import { DiscoverySDRAgent } from '../components/sdr/DiscoverySDRAgent';
import { ApiKeysModalHost } from '../components/settings/ApiKeysModal';
import { ApiKeyFirstRunBanner } from '../components/settings/ApiKeyFirstRunBanner';
import { useApiKeyPromptStore } from '../store/apiKeyPromptStore';
import { okJson } from './netlifyTestUtils';
import { isApiKeyError, callNetlify } from '../utils/authedFetch';

const session = vi.hoisted(() => ({ signedIn: true }));
vi.mock('../lib/supabase', () => ({
  supabase: {
    auth: {
      getUser: async () => ({ data: { user: null } }),
      getSession: async () => ({
        data: { session: session.signedIn ? { access_token: 'test-access-token', user: { id: 'user-1' } } : null },
      }),
    },
    functions: { invoke: async () => ({ data: null, error: new Error('not mocked') }) },
  },
}));
vi.mock('../services/sdrPreferencesService', () => ({
  SDRPreferencesService: { getUserPreferences: vi.fn().mockResolvedValue(null), saveUserPreferences: vi.fn() },
  sdrPreferencesService: { getPreferences: vi.fn().mockResolvedValue({}) },
}));

const mockFetch = vi.fn();
global.fetch = mockFetch;

const noKey = () => okJson({ code: 'NO_API_KEY', provider: 'openai', error: 'Add your OpenAI key.' }, 402);
const urls = () => mockFetch.mock.calls.map(([u]) => String(u));

describe('missing key handling', () => {
  beforeEach(() => {
    mockFetch.mockReset();
    session.signedIn = true;
    useApiKeyPromptStore.setState({ open: false, provider: null, version: 0 });
  });

  it('maps a 402 body to an ApiCallError carrying code and provider', async () => {
    mockFetch.mockResolvedValueOnce(noKey());
    const err = await callNetlify('anything', {}).catch((e) => e);
    expect(isApiKeyError(err)).toBe(true);
    expect(err.code).toBe('NO_API_KEY');
    expect(err.provider).toBe('openai');
  });

  it('VoiceAgentPanel shows the banner and the button opens the keys panel', async () => {
    mockFetch.mockResolvedValueOnce(noKey());
    render(
      <>
        <VoiceAgentPanel />
        <ApiKeysModalHost />
      </>
    );
    fireEvent.change(screen.getByPlaceholderText('Enter contact UUID'), { target: { value: 'c-1' } });
    fireEvent.change(screen.getByPlaceholderText(/just wanted to quickly walk you through/), { target: { value: 'hello' } });
    fireEvent.click(screen.getByText('Generate Voice Message'));

    const banner = await screen.findByTestId('api-key-required');
    expect(banner).toHaveTextContent('Add your OpenAI API key');

    mockFetch.mockResolvedValueOnce(okJson({ keys: [] }));
    fireEvent.click(screen.getByText('Add API key'));
    expect(await screen.findByRole('dialog', { name: 'API keys' })).toBeInTheDocument();
  });

  it('SDR agent shows the banner for INVALID_API_KEY', async () => {
    mockFetch.mockResolvedValueOnce(okJson({ code: 'INVALID_API_KEY', provider: 'openai', error: 'bad key' }, 402));
    render(<DiscoverySDRAgent />);
    fireEvent.change(screen.getByPlaceholderText('Enter contact UUID'), { target: { value: 'c-1' } });
    fireEvent.click(screen.getByRole('button', { name: /discovery/i }));
    const banner = await screen.findByTestId('api-key-required');
    expect(banner).toHaveTextContent(/rejected/i);
    expect(screen.queryByText(/bad key/)).toBeNull();
  });

  it('first-run banner appears for signed-in users without a key and is dismissible', async () => {
    mockFetch.mockResolvedValueOnce(okJson({ keys: [] }));
    render(<ApiKeyFirstRunBanner />);
    expect(await screen.findByTestId('api-key-first-run')).toHaveTextContent('Add your OpenAI key to enable AI features');
    fireEvent.click(screen.getByLabelText('Dismiss'));
    expect(screen.queryByTestId('api-key-first-run')).toBeNull();
  });

  it('first-run banner is hidden when a key exists', async () => {
    mockFetch.mockResolvedValueOnce(okJson({ keys: [{ provider: 'openai', hint: 'abcd' }] }));
    render(<ApiKeyFirstRunBanner />);
    await waitFor(() => expect(mockFetch).toHaveBeenCalled());
    expect(screen.queryByTestId('api-key-first-run')).toBeNull();
  });

  it('signed-out users never trigger an api-keys call', async () => {
    session.signedIn = false;
    render(<ApiKeyFirstRunBanner />);
    await new Promise((r) => setTimeout(r, 20));
    expect(urls().filter((u) => u.includes('api-keys'))).toHaveLength(0);
    expect(screen.queryByTestId('api-key-first-run')).toBeNull();
  });

  it('demo contacts never call api-keys', async () => {
    const demo = { id: 'demo-1', name: 'Demo Person', email: 'demo@example.com', company: 'Demo Co', isMockData: true } as any;
    mockFetch.mockResolvedValue(okJson({ research: { linkedin: '-', company: '-', triggers: [] }, qualification: { score: 5 }, nextActions: [] }));
    render(<DiscoverySDRAgent contact={demo} />);
    fireEvent.click(screen.getByRole('button', { name: /discovery/i }));
    await waitFor(() => expect(mockFetch).toHaveBeenCalled());
    expect(urls().some((u) => u.includes('discovery-sdr'))).toBe(true);
    expect(urls().filter((u) => u.includes('api-keys'))).toHaveLength(0);
  });
});
