-- ============================================================================
-- 122 — Emballage des boutiques relais
-- ============================================================================
-- Prix (FCFA) de l'extra « Emballage » ajouté à l'affichage des plats d'une boutique relais
-- qui n'en propose pas. Il reste à la plateforme (décision du 25/12/2026). 0 = aucun.
-- Doc : architecture/relay-shops.md (« Emballage »). Idempotente.
-- ============================================================================

INSERT INTO settings_app (key, value, description) VALUES
  ('relay_packaging_price', '200'::jsonb, 'Prix (FCFA) de l''emballage ajoute aux plats d''une boutique relais qui n''en propose pas, garde par la plateforme. 0 = aucun.')
ON CONFLICT (key) DO NOTHING;
