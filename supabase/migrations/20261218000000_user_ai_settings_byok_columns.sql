/*
  # [app: contactsfeature] user_ai_settings: add the BYOK columns

  1. Why
     - `user_ai_settings` was first created by 20260107220000_gpt_5_2_upgrade.sql with
       smartcrm_model / smartcrm_fast_model / smartcrm_thinking_model. The BYOK migration
       (20261214000000) used CREATE TABLE IF NOT EXISTS, which skipped the table, so the columns the
       ai-key function and getUserAi() read were never added (found by testing against the live project).
  2. Changes
     - Adds key_last4, key_validated_at, preferred_model (all nullable). Idempotent.
  3. Security
     - No policy changes: the existing owner SELECT/INSERT/UPDATE/DELETE policies already cover them.
*/

ALTER TABLE user_ai_settings ADD COLUMN IF NOT EXISTS key_last4 text;
ALTER TABLE user_ai_settings ADD COLUMN IF NOT EXISTS key_validated_at timestamptz;
ALTER TABLE user_ai_settings ADD COLUMN IF NOT EXISTS preferred_model text;
