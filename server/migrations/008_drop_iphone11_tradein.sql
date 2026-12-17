-- 008 — iPhone UP deja de comprar la serie iPhone 11.
--
-- Saca de settings.tradein_prices (el JSON de admin → Recompra, publicado en
-- /data.js) estas claves exactas:
--   "iPhone 11", "iPhone 11 Pro", "iPhone 11 Pro Max"
--
-- No toca el catálogo de venta (products / product_models / variants). Si hay
-- stock de iPhone 11, sigue a la venta.
--
-- Conserva el resto de los precios, incluidos los que el admin ya editó.
-- Si el JSON guardado no es válido, la fila no se toca: el sitio cae al
-- default de fábrica (catalog-extras.js), que ya no trae la serie 11.
--
-- Idempotente. _migrations la corre una sola vez. El WHERE además exige que
-- alguna de las tres claves exista, así que repetir el UPDATE no reescribe
-- updated_at ni el resto del JSON. json_remove de una clave ausente no borra
-- otras (ni "iPhone 11 Pro" al quitar "iPhone 11").
--
-- "Volver a fábrica" no las reincorpora. Un admin puede volver a agregar un
-- modelo a mano si el negocio cambia de idea: esta migración no vuelve a correr.

UPDATE settings
SET value = json_remove(
      value,
      '$."iPhone 11"',
      '$."iPhone 11 Pro"',
      '$."iPhone 11 Pro Max"'
    ),
    updated_at = datetime('now')
WHERE key = 'tradein_prices'
  AND json_valid(value)
  AND (
    json_type(value, '$."iPhone 11"') IS NOT NULL
    OR json_type(value, '$."iPhone 11 Pro"') IS NOT NULL
    OR json_type(value, '$."iPhone 11 Pro Max"') IS NOT NULL
  );
