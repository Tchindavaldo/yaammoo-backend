-- ============================================================================
-- 126 — Copie des notes vocales WhatsApp, délai de choix du client (boutique relais)
-- ============================================================================
-- wa_voice_files : une note vocale reçue, copiée dans le storage (WhatsApp efface un fichier reçu
-- après 7 jours). Ligne et fichier effacés après settings_app.ai_conversation_retention_days
-- (30, existant), comme la conversation. Doc : architecture/whatsapp-ai.md.
-- relay_client_choice_minutes : sans réponse du client aux plats de remplacement, annulation et
-- remboursement (décision du 31/12/2026). Doc : architecture/relay-shops.md. Idempotente.
-- ============================================================================

CREATE TABLE IF NOT EXISTS wa_voice_files (
  message_id  TEXT PRIMARY KEY,
  phone       TEXT NOT NULL,
  url         TEXT NOT NULL,
  mime_type   TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()   -- date de réception du message
);
CREATE INDEX IF NOT EXISTS idx_wa_voice_files_phone ON wa_voice_files (phone, created_at);
CREATE INDEX IF NOT EXISTS idx_wa_voice_files_created ON wa_voice_files (created_at);
ALTER TABLE wa_voice_files ENABLE ROW LEVEL SECURITY;

INSERT INTO settings_app (key, value, description) VALUES
  ('relay_client_choice_minutes', '20'::jsonb, 'Boutique relais : minutes laissees au client pour choisir un plat de remplacement ; sans reponse, annulation et remboursement.')
ON CONFLICT (key) DO NOTHING;
