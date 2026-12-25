-- ============================================================================
-- 116 — Renvois du code de connexion depuis notre numéro WhatsApp avant Bird
-- ============================================================================
-- « Renvoyer » repart de notre numéro (migration 114) ; Bird prend le relais après
-- `otp_whatsapp_max_resends` renvois. Doc : architecture/auth-phone.md. Idempotente.
-- À appliquer AVANT de déployer le code qui écrit `resends`.
-- ============================================================================

ALTER TABLE wa_login_codes ADD COLUMN IF NOT EXISTS resends INTEGER NOT NULL DEFAULT 0;

INSERT INTO settings_auth (key, value, description) VALUES
  ('otp_whatsapp_max_resends', '5'::jsonb, 'Renvois du code de connexion depuis le numéro WhatsApp de Yaammoo avant de passer à Bird. 0 = Bird dès le premier renvoi.')
ON CONFLICT (key) DO NOTHING;
