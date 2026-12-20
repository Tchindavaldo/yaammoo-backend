-- ============================================================================
-- 106 — Recrutement de marchands par l'agent admin WhatsApp
-- ============================================================================
-- L'agent admin peut contacter le numéro WhatsApp d'un marchand sans boutique (recruit_invite),
-- puis l'agent de recrutement le guide (essai de l'app, création de la boutique) et lui envoie
-- les vidéos d'installation, directement comme vidéo WhatsApp.
--  - wa_recruits : un marchand approché (numéro E.164, nom, statut, qui/quand).
--  - wa_install_videos : vidéos d'installation, à saisir en base (url publique https).
-- Idempotente.
-- ============================================================================

CREATE TABLE IF NOT EXISTS wa_recruits (
  phone      TEXT PRIMARY KEY,
  name       TEXT,
  status     TEXT NOT NULL DEFAULT 'invited',  -- invited | replied | trying | shop_created | declined
  note       TEXT,
  invited_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE wa_recruits ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS wa_install_videos (
  key         TEXT PRIMARY KEY,                 -- identifiant court : install_ios, install_android, create_shop...
  title       TEXT NOT NULL,                    -- titre lu par l'agent
  description TEXT,                             -- quand l'envoyer
  url         TEXT NOT NULL,                    -- lien public https du fichier vidéo (mp4)
  active      BOOLEAN NOT NULL DEFAULT true,
  sort        INTEGER NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE wa_install_videos ENABLE ROW LEVEL SECURITY;
