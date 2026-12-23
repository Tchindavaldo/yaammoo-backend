-- ============================================================================
-- 110 — Agent relais : commandes passées au marchand d'une boutique relais
-- ============================================================================
-- relay_order_requests : une ligne par commande et par boutique essayée.
--   state  waiting   en attente de l'heure limite du créneau (express : tout de suite)
--          sent      envoyée au marchand (un message par créneau), sans réponse
--          confirmed disponibilité confirmée, marchand payé, suivi toutes les N min
--          ready     prête : la commande passe « terminée », le livreur prend la suite
--          switched  annulée chez ce marchand, envoyée à une autre boutique relais
--          cancelled annulée (client remboursé)
--   attempt 1 = première boutique, 2 = boutique de remplacement (jamais deux en attente)
--   batch_key  regroupe les commandes d'un même créneau : un seul message au marchand
--   price_delta  écart sur ce que reçoit le marchand (F) : > 0 prix plus cher accepté dans
--                notre marge (versé en plus, pris sur la marge de la commande) ; < 0 boutique
--                de remplacement moins chère (versé en moins)
-- settings_app :
--   relay_driver_share_percent  part de la course versée au livreur d'une boutique
--                               relais au scan du QR (60, décision du 22/12/2026)
--   relay_reminder_minutes      relance du marchand sans réponse (5)
--   relay_switch_minutes        annulation chez lui et bascule vers une autre boutique (10)
--   relay_cancel_minutes        toujours rien : annulation et remboursement (15)
--   relay_followup_minutes      suivi après confirmation, jusqu'à « prête » (10)
-- Idempotente.
-- ============================================================================

CREATE TABLE IF NOT EXISTS relay_order_requests (
  id               TEXT PRIMARY KEY,
  order_id         TEXT NOT NULL,
  fastfood_id      TEXT NOT NULL,
  merchant_phone   TEXT NOT NULL,
  batch_key        TEXT NOT NULL,
  state            TEXT NOT NULL DEFAULT 'waiting',
  attempt          INTEGER NOT NULL DEFAULT 1,
  due_at           TIMESTAMPTZ NOT NULL,
  sent_at          TIMESTAMPTZ,
  reminded_at      TIMESTAMPTZ,
  confirmed_at     TIMESTAMPTZ,
  last_followup_at TIMESTAMPTZ,
  ready_at         TIMESTAMPTZ,
  payout_phone     TEXT,
  price_delta      INTEGER NOT NULL DEFAULT 0,
  note             TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT relay_order_requests_state_check CHECK (state IN ('waiting', 'sent', 'confirmed', 'ready', 'switched', 'cancelled'))
);
-- Une seule demande ouverte par commande : jamais deux marchands en attente.
CREATE UNIQUE INDEX IF NOT EXISTS relay_order_requests_open_key ON relay_order_requests (order_id) WHERE state IN ('waiting', 'sent', 'confirmed');
CREATE INDEX IF NOT EXISTS relay_order_requests_state_idx ON relay_order_requests (state, due_at);
CREATE INDEX IF NOT EXISTS relay_order_requests_phone_idx ON relay_order_requests (merchant_phone, state);
ALTER TABLE relay_order_requests ENABLE ROW LEVEL SECURITY;

INSERT INTO settings_app (key, value, description) VALUES
  ('relay_driver_share_percent', '60'::jsonb, 'Part de la course (%) versee au livreur d''une boutique relais au scan du QR ; le reste va a la plateforme.'),
  ('relay_reminder_minutes', '5'::jsonb, 'Agent relais : relance du marchand sans reponse (minutes apres l''envoi).'),
  ('relay_switch_minutes', '10'::jsonb, 'Agent relais : annulation chez le marchand muet et bascule vers une autre boutique relais (minutes apres l''envoi).'),
  ('relay_cancel_minutes', '15'::jsonb, 'Agent relais : toujours aucune confirmation, annulation et remboursement du client (minutes apres le premier envoi).'),
  ('relay_followup_minutes', '10'::jsonb, 'Agent relais : suivi de la commande confirmee jusqu''a ce qu''elle soit prete (minutes).')
ON CONFLICT (key) DO NOTHING;
