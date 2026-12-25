-- ============================================================================
-- 117 — Démarchage : aucune réponse sans la validation de l'administrateur, pas de limite par jour
-- ============================================================================
-- Décision du 25/12/2026. Mode `manual` par défaut : chaque réponse d'un restaurant est
-- transmise à l'administrateur avec des réponses proposées ; rien ne part sans sa validation.
-- `outreach_daily_cap` = 1000 : sans limite en pratique (la liste en compte 500 au plus) ;
-- 0 coupe toujours le démarchage. Doc : architecture/whatsapp-outreach.md. Idempotente.
-- ============================================================================

ALTER TABLE wa_outreach_contacts ALTER COLUMN mode SET DEFAULT 'manual';
UPDATE wa_outreach_contacts SET mode = 'manual' WHERE mode = 'auto' AND first_sent_at IS NULL;

UPDATE settings_app
   SET value = '1000'::jsonb,
       description = 'Démarchage WhatsApp : premiers messages envoyés par jour au plus. 1000 = sans limite en pratique ; 0 = aucun envoi.'
 WHERE key = 'outreach_daily_cap' AND value = '10'::jsonb;
