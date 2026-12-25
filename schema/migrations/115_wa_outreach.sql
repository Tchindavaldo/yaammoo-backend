-- ============================================================================
-- 115 — Démarchage des restaurants par WhatsApp, piloté par le super agent admin
-- ============================================================================
-- L'administrateur donne l'ordre au super agent ; l'agent de démarchage écrit au restaurant,
-- poursuit la conversation et rend compte de chaque message. Doc : architecture/whatsapp-outreach.md.
--
--  - wa_outreach_contacts : un restaurant par numéro WhatsApp. Trace des accords (application,
--    menu, logo) avec date et preuve, et du STOP. Un restaurant arrêté ne reçoit plus rien.
--  - outreach_daily_cap : premiers messages par jour au plus (heure de Douala). 0 = coupé.
--  - outreach_sender : 'main' = numéro WhatsApp de Yaammoo ; 'dedicated' = numéro à part
--    (secrets Fly WHATSAPP_OUTREACH_API_KEY et WHATSAPP_OUTREACH_WEBHOOK_SECRET).
-- Aucun restaurant n'est inscrit ici (données hors dépôt). Idempotente.
-- ============================================================================

CREATE TABLE IF NOT EXISTS wa_outreach_contacts (
  phone               TEXT PRIMARY KEY,                    -- E.164
  name                TEXT NOT NULL,
  city                TEXT,
  area                TEXT,                                -- quartier
  landmark            TEXT,                                -- repère
  outlets             TEXT,                                -- autres points de vente
  source              TEXT,                                -- d'où vient le numéro
  status              TEXT NOT NULL DEFAULT 'to_contact'
                      CHECK (status IN ('to_contact', 'contacted', 'talking', 'app', 'relay_ok', 'failed', 'stopped')),
  mode                TEXT NOT NULL DEFAULT 'auto' CHECK (mode IN ('auto', 'manual')),
  guidance            TEXT,                                -- consigne de l'administrateur à l'agent
  channel             TEXT NOT NULL DEFAULT 'main' CHECK (channel IN ('main', 'dedicated')),
  opening             TEXT,                                -- modèle du premier message
  first_sent_at       TIMESTAMPTZ,
  sent_by             TEXT,                                -- administrateur qui a donné l'ordre
  last_error          TEXT,
  introduced_at       TIMESTAMPTZ,                         -- première réponse (présentation + STOP) envoyée
  location_ok_at      TIMESTAMPTZ,                         -- adresse donnée ou confirmée par le restaurant
  pickup_ok           BOOLEAN,                             -- notre livreur peut récupérer sur place
  app_asked_at        TIMESTAMPTZ,                         -- « puis-je vous présenter l'application ? »
  app_consent_at      TIMESTAMPTZ,
  app_consent_proof   TEXT,
  app_presented_at    TIMESTAMPTZ,
  media_asked_at      TIMESTAMPTZ,                         -- « autorisez-vous votre menu et votre logo ? »
  menu_consent_at     TIMESTAMPTZ,
  logo_consent_at     TIMESTAMPTZ,
  media_consent_proof TEXT,
  stopped_at          TIMESTAMPTZ,
  stop_reason         TEXT,
  reported_at         TIMESTAMPTZ,                         -- dernier message dont l'administrateur a reçu le compte rendu
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_wa_outreach_status ON wa_outreach_contacts (status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_wa_outreach_first_sent ON wa_outreach_contacts (first_sent_at);
ALTER TABLE wa_outreach_contacts ENABLE ROW LEVEL SECURITY;

INSERT INTO settings_app (key, value, description) VALUES
  ('outreach_daily_cap', '10'::jsonb, 'Démarchage WhatsApp : premiers messages envoyés par jour au plus (50 maximum). 0 = aucun envoi.'),
  ('outreach_sender', '"main"'::jsonb, 'Démarchage WhatsApp : "main" = numéro WhatsApp de Yaammoo ; "dedicated" = numéro à part (secrets WHATSAPP_OUTREACH_*).')
ON CONFLICT (key) DO NOTHING;
