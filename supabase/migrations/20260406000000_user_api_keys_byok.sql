/*
  # Bring-your-own-key (BYOK) provider API keys

  1. New table
     - `user_api_keys`: one row per (user, provider) holding the user's own provider key, encrypted by the server.
       - `user_id`       uuid, references auth.users(id), cascades on delete
       - `provider`      'openai' | 'elevenlabs'
       - `encrypted_key` AES-256-GCM, format `v1.<base64url(iv)>.<base64url(ciphertext||tag)>`
       - `key_hint`      last 4 characters of the key (display only)
       - `created_at`, `updated_at`
       Primary key (user_id, provider).

  2. Security
     - RLS is ENABLED and NO policies are created for anon/authenticated: the table is reachable only with the
       service role (Netlify functions / Edge Functions), never from the browser. The encrypted key is therefore
       not readable through PostgREST even by its owner.
     - All privileges are revoked from anon and authenticated as a second layer.

  3. Notes
     - Encryption happens in the server (env API_KEY_ENCRYPTION_SECRET); this migration stores ciphertext only.
     - `updated_at` is maintained by a trigger. Idempotent: safe to run more than once.
*/

CREATE TABLE IF NOT EXISTS public.user_api_keys (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('openai', 'elevenlabs')),
  encrypted_key text NOT NULL,
  key_hint text NOT NULL,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now(),
  PRIMARY KEY (user_id, provider)
);

ALTER TABLE public.user_api_keys ENABLE ROW LEVEL SECURITY;

-- Service role only: no policies for anon/authenticated, and no table privileges either.
REVOKE ALL ON TABLE public.user_api_keys FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.user_api_keys_touch_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS user_api_keys_touch_updated_at ON public.user_api_keys;
CREATE TRIGGER user_api_keys_touch_updated_at
  BEFORE UPDATE ON public.user_api_keys
  FOR EACH ROW EXECUTE FUNCTION public.user_api_keys_touch_updated_at();
