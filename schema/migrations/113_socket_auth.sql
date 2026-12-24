-- ============================================================================
-- 113 — Compte prouvé sur le socket (event `prove_user`)
-- ============================================================================
-- L'app envoie son jeton Firebase sur le socket, une fois l'accueil affiché ; le serveur
-- le vérifie. Détail : architecture/socket-events.md (« Compte prouvé »).
--
--  - socket_auth_min_app_version (settings_deployment, R11) : première version d'app qui
--    envoie cette preuve. Dès que platform_min_app_version l'atteint, elle est exigée de
--    tous. Avant, rien ne change pour les versions déjà installées.
-- Aucune table. Idempotente.
-- ============================================================================

INSERT INTO settings_deployment (key, value, description) VALUES
  ('socket_auth_min_app_version', '"1.2.1"'::jsonb, 'Première version d''app qui prouve son compte sur le socket (prove_user). Dès que platform_min_app_version l''atteint, la preuve est exigée de tous.')
ON CONFLICT (key) DO NOTHING;
