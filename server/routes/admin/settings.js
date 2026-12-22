// Configuración editable del admin (/api/admin/settings/*).
//
// Todo lo de acá cambia lo que ve/paga el cliente final, así que escribir es
// solo para admins. Leer queda abierto a cualquier sesión válida para que el
// panel pueda mostrar el estado actual.

const express = require("express");
const settings = require("../../lib/settings");
const audit = require("../../lib/audit");
const { requireAdmin } = require("../../middleware/auth");

const router = express.Router();

// GET  /api/admin/settings/payment-fee  → { rate, enabled }
router.get("/payment-fee", (_req, res) => res.json(settings.getPaymentFee()));

// PATCH /api/admin/settings/payment-fee  { rate?:0..1, enabled?:bool }
router.patch("/payment-fee", requireAdmin, (req, res) => {
  const before = settings.getPaymentFee();
  const { rate, enabled } = req.body || {};
  const patch = {};
  if (rate != null) {
    const r = Number(rate);
    if (!Number.isFinite(r) || r < 0 || r > 1) {
      return res.status(400).json({ error: "rate inválido: usa una fracción entre 0 y 1 (ej. 0.035 = 3,5%)" });
    }
    patch.rate = r;
  }
  if (enabled != null) patch.enabled = !!enabled;
  const after = settings.setPaymentFee(patch);
  audit.log(req, { action: "update", entity_type: "settings", entity_id: "payment-fee", before, after });
  res.json(after);
});

// ----- Precios de recompra (trade-in) -----
// GET → { prices, isDefault }. `isDefault` es true cuando lo guardado coincide
// con catalog-extras (incluido el seed del primer boot). Escribir es solo admin.
router.get("/tradein", (_req, res) => {
  res.json(settings.getTradeinStatus());
});

// PATCH { prices: { "iPhone 14 Pro": { "128GB": 400000 } } } — reemplaza el set completo.
router.patch("/tradein", requireAdmin, (req, res) => {
  const before = settings.getTradeinPrices();
  const { prices } = req.body || {};
  try {
    const after = settings.setTradeinPrices(prices);
    audit.log(req, {
      action: "update", entity_type: "settings", entity_id: "tradein",
      before: { models: Object.keys(before).length },
      after: { models: Object.keys(after).length, prices: after },
    });
    res.json({ prices: after, isDefault: false });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Volver a los precios de fábrica.
router.post("/tradein/reset", requireAdmin, (req, res) => {
  const before = settings.getTradeinPrices();
  const after = settings.resetTradeinPrices();
  audit.log(req, {
    action: "update", entity_type: "settings", entity_id: "tradein",
    before: { models: Object.keys(before).length }, after: { reset: true, models: Object.keys(after).length },
  });
  res.json({ prices: after, isDefault: true });
});

// ----- Credenciales de Mercado Pago -----
// GET nunca devuelve los valores completos. PATCH/DELETE son solo admin.
function mpStatusPublic() {
  return settings.getMpCredentialsStatus();
}

function mpAuditSnapshot(status) {
  return {
    source: status.source,
    accessTokenConfigured: status.accessTokenConfigured,
    accessTokenLast4: status.accessTokenLast4,
    publicKeyLast4: status.publicKeyLast4,
    webhookSecretConfigured: status.webhookSecretConfigured,
    accountNickname: status.accountNickname,
    accountSiteId: status.accountSiteId,
  };
}

function mpApiBase() {
  return String(process.env.MP_API_BASE || "https://api.mercadopago.com").replace(/\/$/, "");
}

async function fetchMpAccount(accessToken) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch(`${mpApiBase()}/users/me`, {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
      signal: ctrl.signal,
    });
    if (res.status === 401 || res.status === 403) {
      throw new Error("Mercado Pago rechazó el Access Token. Revisa que sea de producción y de la cuenta correcta.");
    }
    if (!res.ok) {
      throw new Error(`Mercado Pago no pudo validar el Access Token (HTTP ${res.status}).`);
    }
    const data = await res.json().catch(() => ({}));
    if (!data || (data.id == null && !data.nickname && !data.email)) {
      throw new Error("Mercado Pago respondió sin datos de la cuenta.");
    }
    return {
      id: data.id != null ? String(data.id) : null,
      nickname: data.nickname ? String(data.nickname) : null,
      email: data.email ? String(data.email) : null,
      siteId: data.site_id ? String(data.site_id) : null,
    };
  } catch (err) {
    if (err.name === "AbortError") throw new Error("Mercado Pago no respondió a tiempo al validar el Access Token.");
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

router.get("/mercadopago", (_req, res) => {
  res.json(mpStatusPublic());
});

router.patch("/mercadopago", requireAdmin, async (req, res) => {
  const before = mpStatusPublic();
  const body = req.body || {};
  const allowTest = body.allowTest === true || body.allowTest === "true" || body.allowTest === 1;
  try {
    if (!settings.canEncryptMpCredentials()) {
      return res.status(503).json({
        error: "No se pueden guardar credenciales: falta SETTINGS_ENCRYPTION_KEY (o SESSION_SECRET) en el servidor.",
      });
    }
    const current = settings.getMpCredentials();
    const accessToken = (body.accessToken == null || String(body.accessToken).trim() === "")
      ? current.accessToken
      : String(body.accessToken).trim();
    const publicKey = (body.publicKey == null || String(body.publicKey).trim() === "")
      ? current.publicKey
      : String(body.publicKey).trim();
    const webhookSecret = (body.webhookSecret == null || String(body.webhookSecret).trim() === "")
      ? current.webhookSecret
      : String(body.webhookSecret).trim();

    if (!accessToken) return res.status(400).json({ error: "Access Token requerido" });
    settings.validateMpCredentialValue("accessToken", accessToken, { allowTest });
    if (publicKey) settings.validateMpCredentialValue("publicKey", publicKey, { allowTest });
    if (webhookSecret) settings.validateMpCredentialValue("webhookSecret", webhookSecret, { allowTest });

    const account = await fetchMpAccount(accessToken);
    settings.setMpCredentials({
      accessToken,
      publicKey,
      webhookSecret,
      allowTest,
      account,
      userId: req.user && req.user.id,
    });
    const after = mpStatusPublic();
    audit.log(req, {
      action: "update", entity_type: "settings", entity_id: "mercadopago",
      before: mpAuditSnapshot(before), after: mpAuditSnapshot(after),
    });
    res.json({
      ...after,
      account: {
        id: account.id,
        nickname: account.nickname,
        email: account.email,
        siteId: account.siteId,
      },
    });
  } catch (err) {
    const msg = err.message || "No se pudieron guardar las credenciales";
    const status = /rechazó|no pudo validar|no respondió|sin datos/.test(msg) ? 400 : 400;
    res.status(status).json({ error: msg });
  }
});

router.delete("/mercadopago", requireAdmin, (req, res) => {
  const before = mpStatusPublic();
  settings.clearMpCredentials();
  const after = mpStatusPublic();
  audit.log(req, {
    action: "update", entity_type: "settings", entity_id: "mercadopago",
    before: mpAuditSnapshot(before), after: { ...mpAuditSnapshot(after), revertedToEnv: true },
  });
  res.json(after);
});

module.exports = router;
