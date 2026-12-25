-- ============================================================================
-- 114 — Code de connexion envoyé depuis le numéro WhatsApp de Yaammoo
-- ============================================================================
-- Jusqu'ici Bird générait et envoyait le code depuis un numéro à lui (« Bird Verify »). Quand
-- `otp_whatsapp_own_number` vaut true, le backend génère le code et l'envoie par le module
-- WhatsApp (rauval-backend), depuis le numéro de Yaammoo de CET environnement ; Bird reste
-- le secours. Doc : architecture/auth-phone.md (« Numéro WhatsApp de Yaammoo »).
--
--  - wa_login_codes : une ligne par numéro, le dernier code envoyé. Seule une empreinte
--    (HMAC, clé serveur) est gardée, jamais le code. La ligne est supprimée à la connexion.
--  - otp_whatsapp_own_number (settings_auth) : false = tout par Bird, comme avant. À passer
--    à true APRÈS l'approbation du modèle par Meta sur le compte
--    WhatsApp de cet environnement (scripts/submit-login-code-template.js).
--  - otp_whatsapp_template (settings_auth) : nom du modèle Meta utilisé, pour reprendre un
--    modèle d'authentification déjà approuvé sur le compte au lieu d'en soumettre un.
-- Idempotente.
-- ============================================================================

CREATE TABLE IF NOT EXISTS wa_login_codes (
  phone_number TEXT PRIMARY KEY,                -- E.164 (+237...), destinataire du code
  id           UUID NOT NULL,                   -- renouvelé à chaque envoi, porté par la référence du message
  code_hash    TEXT NOT NULL,
  attempts     INTEGER NOT NULL DEFAULT 0,      -- essais de saisie sur ce code
  status       TEXT NOT NULL DEFAULT 'sent',    -- sent | failed (envoi refusé, Bird a pris le relais)
  expires_at   TIMESTAMPTZ NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS wa_login_codes_id_key ON wa_login_codes (id);
ALTER TABLE wa_login_codes ENABLE ROW LEVEL SECURITY;

INSERT INTO settings_auth (key, value, description) VALUES
  ('otp_whatsapp_own_number', 'false'::jsonb, 'true = le code de connexion part du numéro WhatsApp de Yaammoo (modèle otp_whatsapp_template approuvé par Meta), Bird en secours. false = tout par Bird.'),
  ('otp_whatsapp_template', '"yam_code_connexion"'::jsonb, 'Modèle Meta (catégorie AUTHENTICATION, français, un bouton) du code de connexion, approuvé sur le compte WhatsApp de cet environnement.')
ON CONFLICT (key) DO NOTHING;
