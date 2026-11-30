/*
  # Replay protection for the inbound-email webhook (Mailgun)

  A Mailgun signature (timestamp + token) is valid for 5 minutes, so a captured request could be re-sent in that
  window. `inbound_webhook_tokens` records each accepted token once (primary key); the Netlify function inserts the
  token and treats a unique violation as a replay. Only the service role writes: RLS is enabled with no policies.
*/
CREATE TABLE IF NOT EXISTS inbound_webhook_tokens (
  token text PRIMARY KEY,
  seen_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS inbound_webhook_tokens_seen_at_idx ON inbound_webhook_tokens (seen_at);

ALTER TABLE inbound_webhook_tokens ENABLE ROW LEVEL SECURITY;
