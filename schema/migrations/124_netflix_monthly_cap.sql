-- ============================================================================
-- 124 — Plafond mensuel des bonus Netflix
-- ============================================================================
-- Bonus Netflix livrés tout seuls par mois (calendrier du Cameroun) : décision du 31/12/2026.
-- 0 = aucun. Doc : architecture/bonus-netflix.md. Idempotente.
-- ============================================================================

INSERT INTO settings_app (key, value, description) VALUES
  ('netflix_bonus_monthly_cap', '20'::jsonb, 'Bonus Netflix livres automatiquement par mois (Qezaly debite la carte). Au-dela, le client attend le mois suivant. 0 = aucun.')
ON CONFLICT (key) DO NOTHING;
