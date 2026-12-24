-- ============================================================================
-- 111 — Appels vocaux livreur <-> client, dans l'app (par internet)
-- ============================================================================
-- Voir architecture/calls.md.
--
-- calls : une ligne par appel, gardée comme historique (litiges).
--   status      ringing  sonne chez l'appelé (ou va sonner)
--               accepted conversation en cours
--               ended    terminé, `end_reason` dit pourquoi
--   end_reason  hangup       raccroché après avoir parlé
--               declined     refusé par l'appelé
--               busy         téléphone de l'appelé déjà pris
--               cancelled    l'appelant a raccroché avant la réponse
--               no_answer    personne n'a répondu
--               unreachable  aucun téléphone de l'appelé joignable
--               lost         réseau perdu des deux côtés
--               max_duration durée maximum atteinte (settings_app.call_max_minutes)
--               replaced     l'appelant a relancé un appel depuis le même téléphone
--               failed       échec technique sur le téléphone
--   accepted_at NULL = appel jamais décroché. Durée = ended_at - accepted_at.
--   *_seen_at   dernier signe de vie de chaque téléphone (détection d'un appel mort)
--
-- user_call_devices : téléphones qui savent SONNER (nouvelle app seulement).
--   Séparée de user_push_tokens : sur iPhone le jeton d'appel (VoIP) n'est pas celui
--   des notifications, et une ancienne app ne saurait pas afficher un appel.
--   Un téléphone n'appartient qu'au dernier compte connecté (clé = device_id).
--
-- settings_app :
--   calls_enabled       interrupteur général des appels
--   call_ring_seconds   durée de la sonnerie avant « pas de réponse »
--   call_max_minutes    durée maximum d'une conversation (coût maîtrisé)
--   call_max_per_order  appels maximum pour une même commande
--   call_phone_fallback_seconds  attente du signal « ça sonne » avant de proposer l'appel
--                       par téléphone (opérateur) ; 0 = jamais proposé, numéro jamais donné
-- Idempotente.
-- ============================================================================

CREATE TABLE IF NOT EXISTS calls (
  id               UUID PRIMARY KEY,
  order_id         TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  caller_id        TEXT REFERENCES users(id) ON DELETE SET NULL,
  callee_id        TEXT REFERENCES users(id) ON DELETE SET NULL,
  caller_role      TEXT NOT NULL,
  caller_device_id TEXT,
  callee_device_id TEXT,
  status           TEXT NOT NULL DEFAULT 'ringing',
  end_reason       TEXT,
  ended_by         TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  rang_at          TIMESTAMPTZ,
  accepted_at      TIMESTAMPTZ,
  ended_at         TIMESTAMPTZ,
  caller_seen_at   TIMESTAMPTZ,
  callee_seen_at   TIMESTAMPTZ,
  CONSTRAINT calls_caller_role_check CHECK (caller_role IN ('driver', 'client')),
  CONSTRAINT calls_status_check CHECK (status IN ('ringing', 'accepted', 'ended')),
  CONSTRAINT calls_ended_by_check CHECK (ended_by IS NULL OR ended_by IN ('caller', 'callee', 'system'))
);
-- Un seul appel en cours par commande : si les deux s'appellent en même temps, le second
-- est refusé et son téléphone sonne.
CREATE UNIQUE INDEX IF NOT EXISTS calls_active_order_key ON calls (order_id) WHERE status <> 'ended';
CREATE INDEX IF NOT EXISTS calls_active_idx ON calls (created_at) WHERE status <> 'ended';
CREATE INDEX IF NOT EXISTS calls_order_idx ON calls (order_id, created_at DESC);
ALTER TABLE calls ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS user_call_devices (
  device_id   TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  platform    TEXT NOT NULL,
  token       TEXT NOT NULL,
  app_version TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT user_call_devices_platform_check CHECK (platform IN ('ios', 'android'))
);
CREATE INDEX IF NOT EXISTS user_call_devices_user_idx ON user_call_devices (user_id);
ALTER TABLE user_call_devices ENABLE ROW LEVEL SECURITY;

INSERT INTO settings_app (key, value, description) VALUES
  ('calls_enabled', 'true'::jsonb, 'Appels vocaux livreur <-> client dans l''app : interrupteur general.'),
  ('call_ring_seconds', '30'::jsonb, 'Appels : duree de la sonnerie avant « pas de reponse » (secondes).'),
  ('call_max_minutes', '15'::jsonb, 'Appels : duree maximum d''une conversation (minutes).'),
  ('call_max_per_order', '20'::jsonb, 'Appels : nombre maximum d''appels pour une meme commande.'),
  ('call_phone_fallback_seconds', '15'::jsonb, 'Appels : secondes sans signal avant de proposer l''appel par telephone (0 = jamais).')
ON CONFLICT (key) DO NOTHING;
