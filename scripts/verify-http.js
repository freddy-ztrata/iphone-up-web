// Smoke test HTTP: levanta el server real y golpea las rutas nuevas.
//
//   npm run verify:http
//
// Complementa verify-emails.js (que prueba las libs sin red): esto confirma que
// las rutas estén MONTADAS donde creemos, que la auth y los rate-limits estén
// puestos, y que un webhook sin firma válida se rechace de verdad.
//
// Aislamiento igual que el otro script: DATA_DIR temporal, RESEND_API_KEY vacío
// (dry-run) y un puerto alto. No toca la DB real ni manda un solo correo.

const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const http = require("http");

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "iphoneup-http-"));
const PORT = 8000 + Math.floor(Math.random() * 900);
const MP_MOCK_PORT = 9100 + Math.floor(Math.random() * 80);
const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN_EMAIL = "verify-admin@iphoneup.cl";
const ADMIN_PASS = "verify-" + crypto.randomBytes(9).toString("hex");
const WH_SECRET = "whsec_" + crypto.randomBytes(24).toString("base64");
const MP_TOKEN = "APP_USR-VERIFYTOKEN0000000000001234";
const MP_TOKEN_BAD = "APP_USR-VERIFYTOKEN0000000000000000";
const MP_PUB = "APP_USR-verifypubkey000000005678";
const MP_WH = "mp-webhook-secret-abcd";
const MP_ENV_TOKEN = "APP_USR-ENVTOKEN0000000000009999";

process.env.DATA_DIR = TMP_DIR;
process.env.PORT = String(PORT);
process.env.PUBLIC_URL = BASE;
process.env.RESEND_API_KEY = "";
process.env.RESEND_WEBHOOK_SECRET = WH_SECRET;
process.env.EMAIL_SCHEDULER_ENABLED = "false";
process.env.SESSION_SECRET = crypto.randomBytes(24).toString("hex");
process.env.SETTINGS_ENCRYPTION_KEY = crypto.randomBytes(24).toString("hex");
process.env.ADMIN_BOOTSTRAP_EMAIL = ADMIN_EMAIL;
process.env.ADMIN_BOOTSTRAP_PASSWORD = ADMIN_PASS;
process.env.USE_DB_CATALOG = "true";
process.env.MP_API_BASE = `http://127.0.0.1:${MP_MOCK_PORT}`;
delete process.env.MP_ACCESS_TOKEN;
delete process.env.MP_PUBLIC_KEY;
delete process.env.MP_WEBHOOK_SECRET;

let mpMock;
function startMpMock() {
  return new Promise((resolve, reject) => {
    mpMock = http.createServer((req, res) => {
      if (req.method === "GET" && req.url === "/users/me") {
        const auth = req.headers.authorization || "";
        if (auth === "Bearer " + MP_TOKEN) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({
            id: 4242, nickname: "IPHONEUPTEST", email: "mp-verify@example.com", site_id: "MLC",
          }));
          return;
        }
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ message: "invalid token" }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    mpMock.listen(MP_MOCK_PORT, "127.0.0.1", () => resolve());
    mpMock.on("error", reject);
  });
}

// ---------------------------------------------------------------- harness
let passed = 0;
const failures = [];
let group = "";

function section(name) { group = name; console.log(`\n\x1b[1m${name}\x1b[0m`); }
async function check(label, fn) {
  try {
    await fn();
    passed++;
    console.log(`  \x1b[32m✓\x1b[0m ${label}`);
  } catch (err) {
    failures.push(`${group} → ${label}: ${err.message}`);
    console.log(`  \x1b[31m✗\x1b[0m ${label}\n      ${err.message}`);
  }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || "assert falló"); }
function assertEq(a, b, msg) {
  if (a !== b) throw new Error(`${msg || "esperaba"} ${JSON.stringify(b)}, obtuve ${JSON.stringify(a)}`);
}
function firstVariant(products) {
  for (const p of products || []) {
    for (const m of p.models || []) {
      for (const s of m.storages || []) {
        if (s.variant_id != null) return s;
      }
    }
  }
  return null;
}

let cookie = "";
async function req(method, url, { body, headers = {}, auth = false, raw = false } = {}) {
  const opts = { method, headers: { ...headers } };
  if (body !== undefined) {
    opts.headers["Content-Type"] = "application/json";
    opts.body = raw ? body : JSON.stringify(body);
  }
  if (auth && cookie) opts.headers.Cookie = cookie;
  const res = await fetch(BASE + url, opts);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* html/js */ }
  return { status: res.status, text, json, headers: res.headers };
}

// Variante binaria: `res.text()` destruye un PNG (lo decodifica como UTF-8), y
// las imágenes de los emails hay que mirarlas byte a byte para saber si son un
// PNG de verdad o el JSON de un error.
async function reqBuf(url, headers = {}) {
  const res = await fetch(BASE + url, { headers });
  return { status: res.status, buf: Buffer.from(await res.arrayBuffer()), headers: res.headers };
}

// ---------------------------------------------------------------- boot
require("../server/index.js");

async function waitForBoot() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(BASE + "/api/health");
      if (r.ok) return;
    } catch { /* todavía no escucha */ }
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error("el server no respondió /api/health en 15s");
}

function svixHeaders(bodyStr, { secret = WH_SECRET, ts = Math.floor(Date.now() / 1000), id = "msg_verify" } = {}) {
  const sig = crypto.createHmac("sha256", Buffer.from(secret.replace(/^whsec_/, ""), "base64"))
    .update(`${id}.${ts}.${bodyStr}`).digest("base64");
  return { "svix-id": id, "svix-timestamp": String(ts), "svix-signature": `v1,${sig}` };
}

// ---------------------------------------------------------------- run
async function main() {
  await startMpMock();
  await waitForBoot();
  console.log(`\x1b[2m${BASE} · DATA_DIR ${TMP_DIR}\x1b[0m`);

  // ==========================================================
  section("Healthcheck y catálogo");
  // ==========================================================
  let health;
  await check("/api/health responde con el bloque de emails", async () => {
    const r = await req("GET", "/api/health");
    assertEq(r.status, 200);
    health = r.json;
    assert(health.emails, "no vino el bloque emails");
    assert(!health.emails.err, "error en el diagnóstico: " + health.emails.err);
    assertEq(health.emails.provider, "dry-run", "proveedor");
    assertEq(typeof health.emails.carts, "number", "conteo de carritos");
  });
  await check("/api/health no filtra la API key ni direcciones de clientes", async () => {
    const r = await req("GET", "/api/health");
    assert(!/RESEND_API_KEY|re_[A-Za-z0-9]{10}/.test(r.text), "parece haber una API key en la respuesta");
  });
  await check("/data.js expone window.CART_CAPTURE", async () => {
    const r = await req("GET", "/data.js");
    assertEq(r.status, 200);
    assert(r.text.includes("window.CART_CAPTURE"), "falta CART_CAPTURE en /data.js");
    assert(/window\.CART_CAPTURE\s*=\s*\{"enabled":true/.test(r.text), "CART_CAPTURE debería venir habilitado por default");
  });

  // ==========================================================
  section("Captura y restauración del carro");
  // ==========================================================
  // Un producto real del catálogo servido.
  const dataJs = (await req("GET", "/data.js")).text;
  const sandbox = { window: {}, sessionStorage: { getItem: () => null, setItem: () => {} } };
  new Function("window", "sessionStorage", dataJs)(sandbox.window, sandbox.sessionStorage);
  const entry = (sandbox.window.CATALOG || []).find(e => (e.storages || []).length);
  assert(entry, "el catálogo servido vino vacío — no se puede probar la captura");
  const storage0 = entry.storages[0];
  const realItem = {
    model: entry.model || entry.name,
    storage: storage0.s,
    color: storage0.color || "",
    price: storage0.p,
    phoneId: entry.phoneId ?? entry.id,
    qty: 1,
  };

  let token = null;
  await check("POST /api/cart/capture guarda el carro y devuelve un token", async () => {
    const r = await req("POST", "/api/cart/capture", {
      body: { email: "smoke@ejemplo.cl", name: "Smoke Test", items: [realItem], source: "checkout" },
    });
    assertEq(r.status, 200, "status");
    assert(r.json.captured, "no marcó captured");
    assert(/^[a-f0-9]{32}$/.test(r.json.token), "token con formato raro: " + r.json.token);
    token = r.json.token;
  });

  await check("el precio del body NO se cree: manda el de la DB", async () => {
    const r = await req("POST", "/api/cart/capture", {
      body: { email: "smoke@ejemplo.cl", items: [{ ...realItem, price: 1 }] },
    });
    assertEq(r.status, 200);
    assertEq(r.json.subtotal, storage0.p, "subtotal");
  });

  await check("reusar el token actualiza en vez de crear otro carro", async () => {
    const r = await req("POST", "/api/cart/capture", {
      body: { token, email: "smoke@ejemplo.cl", items: [realItem, realItem] },
    });
    assertEq(r.json.token, token, "debería devolver el mismo token");
    assertEq(r.json.itemCount, 2);
  });

  await check("rechaza un email inválido y un carro vacío", async () => {
    assertEq((await req("POST", "/api/cart/capture", { body: { email: "no-es-mail", items: [realItem] } })).status, 400);
    assertEq((await req("POST", "/api/cart/capture", { body: { email: "a@b.cl", items: [] } })).status, 400);
  });

  await check("GET /api/cart/:token restaura el carro", async () => {
    const r = await req("GET", "/api/cart/" + token);
    assertEq(r.status, 200);
    assertEq(r.json.token, token);
    assert(Array.isArray(r.json.items) && r.json.items.length, "no devolvió items");
    assertEq(r.json.items[0].price, storage0.p, "el precio restaurado debería salir de la DB");
    assertEq(r.headers.get("cache-control"), "no-store", "no debería cachearse: trae datos personales");
  });

  await check("no filtra ip, user agent ni el historial de recordatorios", async () => {
    const r = await req("GET", "/api/cart/" + token);
    const keys = Object.keys(r.json);
    for (const leak of ["ip", "user_agent", "userAgent", "reminder1hSentAt", "reminder24hSentAt", "consent"]) {
      assert(!keys.includes(leak), `la respuesta pública incluye ${leak}`);
    }
  });

  await check("un token inexistente o mal formado da 404", async () => {
    assertEq((await req("GET", "/api/cart/" + "f".repeat(32))).status, 404);
    assertEq((await req("GET", "/api/cart/no-es-un-token")).status, 404);
  });

  // ==========================================================
  section("Imágenes de los emails");
  // ==========================================================
  // El endpoint es PÚBLICO (lo abre el proxy de Gmail, sin sesión) y recibe la
  // ruta por query string: acá se verifica que la whitelist esté puesta de
  // verdad y no solo en la lib.
  const PNG_MAGIC = "89504e470d0a1a0a";

  await check("una foto real del catálogo vuelve como PNG", async () => {
    const r = await reqBuf("/api/emails/image?src=assets%2Fiphones%2Fvariants%2F14-pro.webp&s=136");
    assertEq(r.status, 200);
    assertEq(r.headers.get("content-type"), "image/png");
    assertEq(r.buf.subarray(0, 8).toString("hex"), PNG_MAGIC, "no arranca con la firma PNG:");
    assert(r.buf.length > 500, "el PNG salió sospechosamente chico: " + r.buf.length);
    assert(/max-age=\d{5,}/.test(r.headers.get("cache-control") || ""), "sin cache larga");
    assertEq(r.headers.get("cross-origin-resource-policy"), "cross-origin", "CORP:");
  });

  await check("el ETag ahorra la segunda descarga", async () => {
    const first = await reqBuf("/api/emails/image?src=assets%2Fiphones%2Fvariants%2F14-pro.webp&s=136");
    const etag = first.headers.get("etag");
    assert(etag, "no mandó ETag");
    const second = await reqBuf("/api/emails/image?src=assets%2Fiphones%2Fvariants%2F14-pro.webp&s=136", {
      "If-None-Match": etag,
    });
    assertEq(second.status, 304, "debería contestar 304");
  });

  await check("traversal, dominios ajenos y archivos que no son fotos dan 400", async () => {
    const bad = [
      "../../server/db.js",
      "assets/../server/db.js",
      "assets/iphones/../../.env",
      "/etc/passwd",
      "..%2f..%2fserver%2fdb.js",
      "%2e%2e%2f%2e%2e%2fserver%2fdb.js",
      "https://evil.example/x.png",
      "//evil.example/x.png",
      "javascript:alert(1)",
      "data:image/png;base64,AAAA",
      "assets/vendor/alpine.min.js",
      "assets/fonts/inter-latin.woff2",
      "uploads/products/shell.php",
      "",
    ];
    for (const src of bad) {
      const r = await reqBuf(`/api/emails/image?src=${encodeURIComponent(src)}&s=136`);
      assertEq(r.status, 400, `debería rechazar ${JSON.stringify(src)}:`);
    }
  });

  await check("una ruta permitida pero sin archivo cae al placeholder", async () => {
    const r = await reqBuf("/api/emails/image?src=uploads%2Fproducts%2Fborrada0000.webp&s=136");
    assertEq(r.status, 200, "debería servir el placeholder, no un error");
    assertEq(r.buf.subarray(0, 8).toString("hex"), PNG_MAGIC);
  });

  await check("un tamaño fuera de la whitelist cae al default en vez de fallar", async () => {
    for (const s of ["99999", "-1", "abc", ""]) {
      const r = await reqBuf(`/api/emails/image?src=assets%2Fiphones%2Fiphone-13.webp&s=${encodeURIComponent(s)}`);
      assertEq(r.status, 200, `s=${JSON.stringify(s)}:`);
      assertEq(r.buf.subarray(0, 8).toString("hex"), PNG_MAGIC);
    }
  });

  await check("el logo del header se sirve y es un PNG", async () => {
    const r = await reqBuf("/assets/email/logo.png");
    assertEq(r.status, 200);
    assertEq(r.headers.get("content-type"), "image/png");
    assertEq(r.buf.subarray(0, 8).toString("hex"), PNG_MAGIC);
    // Sin esto un webmail que baje la imagen directo se la come el CORP de helmet.
    assertEq(r.headers.get("cross-origin-resource-policy"), "cross-origin", "CORP:");
  });

  await check("el email renderizado apunta a URLs absolutas que este server sirve", async () => {
    // Cierra el círculo: se renderiza el email como saldría a producción y se
    // pide CADA imagen contra el server real. Una ruta mal escrita en un fixture
    // (pasó con `variants/iphone-14-pro.webp`) falla acá y no en la bandeja
    // del cliente.
    const rendered = require("../server/lib/email-templates").render("order_paid", {
      ...require("../server/lib/email-fixtures").build("order_paid", {}),
      publicUrl: BASE,
    });
    assert(rendered.html.includes(`${BASE}/assets/email/logo.png`), "el logo no es absoluto");
    assert(rendered.html.includes(`${BASE}/api/emails/image?src=`), "las fotos no pasan por el endpoint");
    for (const m of rendered.html.matchAll(/\ssrc="([^"]*)"/g)) {
      assert(/^https?:\/\//i.test(m[1]), "src relativo en el email: " + m[1]);
    }
    // Y todo lo que referencia tiene que responder de verdad.
    for (const m of rendered.html.matchAll(/\ssrc="([^"]*)"/g)) {
      const url = m[1].replace(/&amp;/g, "&");
      const img = await reqBuf(url.slice(BASE.length));
      assertEq(img.status, 200, `no carga ${url}:`);
      assertEq(img.buf.subarray(0, 8).toString("hex"), PNG_MAGIC, `${url} no es PNG:`);
    }
  });

  // ==========================================================
  section("Baja de emails");
  // ==========================================================
  const emailToken = require("../server/lib/email-token");
  const unsubEmail = "baja-smoke@ejemplo.cl";

  await check("un link sin firma válida se rechaza", async () => {
    const r = await req("GET", `/api/emails/unsubscribe?e=${encodeURIComponent(unsubEmail)}&t=falsificado`);
    assertEq(r.status, 400);
    assert(r.text.includes("No pudimos procesar"), "no mostró la página de error");
  });

  await check("la página de baja escapa el email de la query (XSS)", async () => {
    const evil = '"><script>alert(1)</script>';
    const r = await req("GET", `/api/emails/unsubscribe?e=${encodeURIComponent(evil)}&t=x`);
    assert(!r.text.includes("<script>alert(1)</script>"), "inyectó un <script> desde la query string");
  });

  await check("un link firmado da de baja y lo dice", async () => {
    const t = emailToken.sign(unsubEmail);
    const r = await req("GET", `/api/emails/unsubscribe?e=${encodeURIComponent(unsubEmail)}&t=${t}`);
    assertEq(r.status, 200);
    assert(r.text.includes("te dimos de baja"), "no confirmó la baja");
  });

  await check("el POST de un clic (RFC 8058) también funciona", async () => {
    const other = "baja2-smoke@ejemplo.cl";
    const r = await req("POST", "/api/emails/unsubscribe", { body: { e: other, t: emailToken.sign(other) } });
    assertEq(r.status, 200);
    assertEq(r.json.ok, true);
  });

  // ==========================================================
  section("Webhook de Resend");
  // ==========================================================
  await check("sin firma válida responde 401", async () => {
    const r = await req("POST", "/api/emails/webhook", { body: { type: "email.bounced", data: { to: ["x@y.cl"] } } });
    assertEq(r.status, 401);
  });

  await check("con firma válida responde 200 y guarda el evento", async () => {
    const payload = JSON.stringify({ type: "email.delivered", data: { email_id: "evt-1", to: ["smoke@ejemplo.cl"] } });
    const r = await req("POST", "/api/emails/webhook", { body: payload, raw: true, headers: svixHeaders(payload) });
    assertEq(r.status, 200);
    await new Promise(res => setTimeout(res, 120)); // el procesamiento va después de responder
    const db = require("../server/db");
    assert(db.prepare("SELECT COUNT(*) AS n FROM email_events WHERE provider_id = 'evt-1'").get().n === 1, "no se guardó el evento");
  });

  await check("un rebote duro firmado manda la dirección a la lista de exclusión", async () => {
    const payload = JSON.stringify({
      type: "email.bounced",
      data: { email_id: "evt-2", to: ["rebote-smoke@ejemplo.cl"], bounce: { type: "hard" } },
    });
    const r = await req("POST", "/api/emails/webhook", { body: payload, raw: true, headers: svixHeaders(payload, { id: "msg_2" }) });
    assertEq(r.status, 200);
    await new Promise(res => setTimeout(res, 120));
    const db = require("../server/db");
    const row = db.prepare("SELECT * FROM email_suppressions WHERE email = 'rebote-smoke@ejemplo.cl'").get();
    assert(row, "no quedó en la lista de exclusión");
    assertEq(row.reason, "bounce");
  });

  await check("un rebote blando NO excluye (buzón lleno, fuera de oficina)", async () => {
    const payload = JSON.stringify({
      type: "email.bounced",
      data: { email_id: "evt-3", to: ["blando-smoke@ejemplo.cl"], bounce: { type: "soft" } },
    });
    await req("POST", "/api/emails/webhook", { body: payload, raw: true, headers: svixHeaders(payload, { id: "msg_3" }) });
    await new Promise(res => setTimeout(res, 120));
    const db = require("../server/db");
    assert(!db.prepare("SELECT 1 FROM email_suppressions WHERE email = 'blando-smoke@ejemplo.cl'").get(),
      "un rebote blando no debería excluir para siempre");
  });

  // ==========================================================
  section("Admin: auth de las rutas nuevas");
  // ==========================================================
  for (const p of ["/api/admin/carts", "/api/admin/emails/config", "/api/admin/emails/log", "/api/admin/emails/suppressions", "/api/admin/settings/tradein", "/api/admin/settings/mercadopago"]) {
    await check(`GET ${p} sin sesión da 401`, async () => {
      assertEq((await req("GET", p)).status, 401);
    });
  }
  await check("escribir recompra sin sesión da 401", async () => {
    assertEq((await req("PATCH", "/api/admin/settings/tradein", { body: { prices: {} } })).status, 401);
    assertEq((await req("POST", "/api/admin/settings/tradein/reset", { body: {} })).status, 401);
  });
  await check("escribir Mercado Pago sin sesión da 401", async () => {
    assertEq((await req("PATCH", "/api/admin/settings/mercadopago", { body: { accessToken: MP_TOKEN } })).status, 401);
    assertEq((await req("DELETE", "/api/admin/settings/mercadopago")).status, 401);
  });
  await check("POST stock sin sesión da 401 y no abre la puerta", async () => {
    const r = await req("POST", "/api/admin/products/variants/1/stock", {
      body: { delta: 1, reason: "manual", note: "anon" },
    });
    assertEq(r.status, 401);
    assertEq(r.json.error, "No autenticado");
    assert((r.headers.get("cache-control") || "").includes("no-store"), "la 401 de admin no debe cachearse");
  });

  await check("login del admin bootstrap", async () => {
    const res = await fetch(BASE + "/api/admin/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASS }),
    });
    assertEq(res.status, 200, "status del login");
    const setCookie = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get("set-cookie")];
    const raw = setCookie.filter(Boolean).join("; ");
    assert(/Path=\//.test(raw), "la cookie de sesión no tiene Path=/");
    assert(/SameSite=Lax/i.test(raw), "la cookie de sesión no es SameSite=Lax");
    assert(/HttpOnly/i.test(raw), "la cookie de sesión no es HttpOnly");
    cookie = setCookie.filter(Boolean).map(c => c.split(";")[0]).join("; ");
    assert(cookie, "no vino la cookie de sesión");
  });

  await check("un admin autenticado puede guardar stock y el anónimo sigue en 401", async () => {
    const list = await req("GET", "/api/admin/products", { auth: true });
    assertEq(list.status, 200);
    assert((list.headers.get("cache-control") || "").includes("no-store"), "el catálogo admin no debe cachearse");
    const variant = firstVariant(list.json.products);
    assert(variant, "no hay variantes para ajustar");
    const before = Number(variant.stock) || 0;
    const saved = await req("POST", "/api/admin/products/variants/" + variant.variant_id + "/stock", {
      auth: true,
      body: { delta: 3, reason: "manual", note: "verify-http" },
    });
    assertEq(saved.status, 200, saved.json && saved.json.error);
    assertEq(saved.json.stock, before + 3);
    const anon = await req("POST", "/api/admin/products/variants/" + variant.variant_id + "/stock", {
      body: { delta: 9, reason: "manual" },
    });
    assertEq(anon.status, 401);
    assertEq(anon.json.error, "No autenticado");
    const again = await req("GET", "/api/admin/products", { auth: true });
    let stockNow = null;
    for (const p of again.json.products) {
      for (const m of p.models || []) {
        const hit = (m.storages || []).find(s => s.variant_id === variant.variant_id);
        if (hit) stockNow = hit.stock;
      }
    }
    assertEq(stockNow, before + 3, "el 401 anónimo movió el stock");
  });

  await check("GET /api/admin/emails/config devuelve config + proveedor", async () => {
    const r = await req("GET", "/api/admin/emails/config", { auth: true });
    assertEq(r.status, 200);
    assertEq(r.json.provider.mode, "dry-run");
    assertEq(r.json.provider.webhookSecretConfigured, true);
    assert(r.json.config && r.json.templates.length >= 7, "faltan templates en la respuesta");
    assert(!JSON.stringify(r.json).includes(WH_SECRET), "el config filtra el secreto del webhook");
  });

  await check("PATCH de la config guarda y valida", async () => {
    const ok = await req("PATCH", "/api/admin/emails/config", { auth: true, body: { followupDays: 10, cartExpireDays: 21 } });
    assertEq(ok.status, 200);
    assertEq(ok.json.config.followupDays, 10);
    const bad = await req("PATCH", "/api/admin/emails/config", { auth: true, body: { from: "no-es-un-correo" } });
    assertEq(bad.status, 400, "debería rechazar un remitente inválido");
  });

  await check("el PATCH queda registrado en el audit log", async () => {
    const r = await req("GET", "/api/admin/audit-log?entity_type=settings", { auth: true });
    assertEq(r.status, 200);
    const entries = r.json.entries || r.json;
    assert(entries.some(e => e.entity_id === "emails"), "no quedó rastro del cambio de emails");
  });

  await check("POST /api/admin/emails/test responde en dry-run", async () => {
    const r = await req("POST", "/api/admin/emails/test", { auth: true, body: {} });
    assertEq(r.status, 200);
    assertEq(r.json.result.status, "dry_run");
    assertEq(r.json.result.template, "test", "sin `template` debería caer al de siempre");
  });

  // Un botón por template en el panel: acá se prueban todos, uno por uno.
  await check("se puede probar CADA template con datos ficticios", async () => {
    const cfg = await req("GET", "/api/admin/emails/config", { auth: true });
    const testable = cfg.json.testable || [];
    assert(testable.length >= 8, `esperaba ≥8 templates probables, hay ${testable.length}`);
    for (const t of testable) {
      const r = await req("POST", "/api/admin/emails/test", { auth: true, body: { template: t.id } });
      assertEq(r.status, 200, `${t.id}:`);
      assertEq(r.json.result.status, "dry_run", `${t.id}:`);
      assertEq(r.json.result.mode, "dry-run", `${t.id}:`);
      assert(r.json.result.subject.startsWith("[PRUEBA] "), `${t.id}: asunto sin marcar`);
      assert(r.json.result.templateLabel, `${t.id}: falta la etiqueta en la respuesta`);
      // Sin `to` explícito tiene que ir al admin logueado, no a un fijo.
      assertEq(r.json.result.to, ADMIN_EMAIL, `${t.id}: destinatario por default`);
    }
  });

  await check("el aviso interno se prueba aunque internalTo esté vacío y no lo guarda", async () => {
    await req("PATCH", "/api/admin/emails/config", { auth: true, body: { internalTo: "" } });
    const r = await req("POST", "/api/admin/emails/test", { auth: true, body: { template: "internal_new_order" } });
    assertEq(r.status, 200);
    assertEq(r.json.result.status, "dry_run");
    assertEq(r.json.result.to, ADMIN_EMAIL);
    const cfg = await req("GET", "/api/admin/emails/config", { auth: true });
    assertEq(cfg.json.config.internalTo, "", "la prueba dejó el destinatario guardado en la config");
  });

  await check("la prueba acepta otro destinatario válido y rechaza uno inválido", async () => {
    const ok = await req("POST", "/api/admin/emails/test", { auth: true, body: { template: "order_paid", to: "otro.destino@example.com" } });
    assertEq(ok.status, 200);
    assertEq(ok.json.result.to, "otro.destino@example.com");
    const bad = await req("POST", "/api/admin/emails/test", { auth: true, body: { to: "no-es-un-correo" } });
    assertEq(bad.status, 400, "debería rechazar un destinatario inválido");
  });

  await check("la whitelist de templates rechaza lo que no está registrado", async () => {
    for (const bad of ["__proto__", "constructor", "toString", "no_existe"]) {
      const r = await req("POST", "/api/admin/emails/test", { auth: true, body: { template: bad } });
      assertEq(r.status, 400, `aceptó ${bad}:`);
    }
  });

  await check("las pruebas quedan en el historial marcadas y no inventan órdenes", async () => {
    const r = await req("GET", "/api/admin/emails/log?template=order_paid", { auth: true });
    assertEq(r.status, 200);
    const test = (r.json.entries || []).find(e => (e.subject || "").startsWith("[PRUEBA] "));
    assert(test, "no quedó registrada la prueba de order_paid");
    assertEq(test.order_id, null, "la prueba colgó la fila de una orden inexistente");
    assertEq(test.status, "dry_run");
  });

  await check("la prueba queda en el audit log", async () => {
    const r = await req("GET", "/api/admin/audit-log?entity_type=email", { auth: true });
    assertEq(r.status, 200);
    const entries = r.json.entries || r.json;
    assert(entries.some(e => e.entity_id === "order_paid"), "no quedó rastro de la prueba de order_paid");
  });

  await check("POST /api/admin/emails/run-scheduler corre un ciclo", async () => {
    const r = await req("POST", "/api/admin/emails/run-scheduler", { auth: true, body: {} });
    assertEq(r.status, 200);
    assert(r.json.result && Array.isArray(r.json.result.errors), "shape inesperado");
    assertEq(r.json.result.errors.length, 0, "errores: " + (r.json.result.errors || []).join(" | "));
  });

  await check("GET /api/admin/carts lista con resumen", async () => {
    const r = await req("GET", "/api/admin/carts", { auth: true });
    assertEq(r.status, 200);
    assert(r.json.carts.length >= 1, "no listó ningún carro");
    assert(r.json.summary && typeof r.json.summary.recoveryRate === "number", "falta el resumen");
    assert(r.json.page && typeof r.json.page.total === "number", "falta la paginación");
  });

  await check("GET /api/admin/carts/:id trae los emails del carro", async () => {
    const list = await req("GET", "/api/admin/carts?has_email=1", { auth: true });
    const id = list.json.carts[0].id;
    const r = await req("GET", "/api/admin/carts/" + id, { auth: true });
    assertEq(r.status, 200);
    assert(Array.isArray(r.json.emails), "no vino el historial de emails");
    assert(r.json.resumeUrl.includes("/checkout?rc="), "falta el link de recuperación");
  });

  await check("el reenvío manual funciona y queda en el log", async () => {
    const list = await req("GET", "/api/admin/carts?has_email=1", { auth: true });
    const id = list.json.carts[0].id;
    const r = await req("POST", `/api/admin/carts/${id}/remind`, { auth: true, body: { kind: "1h" } });
    assertEq(r.status, 200);
    assertEq(r.json.result.status, "dry_run");
    const log = await req("GET", "/api/admin/emails/log?template=cart_reminder_1h", { auth: true });
    assert(log.json.entries.length >= 1, "el reenvío no quedó en el historial");
  });

  await check("la lista de exclusión se administra desde el panel", async () => {
    const add = await req("POST", "/api/admin/emails/suppressions", { auth: true, body: { email: "manual@ejemplo.cl", reason: "manual" } });
    assertEq(add.status, 201);
    const list = await req("GET", "/api/admin/emails/suppressions", { auth: true });
    assert(list.json.suppressions.some(s => s.email === "manual@ejemplo.cl"), "no aparece en la lista");
    const del = await req("DELETE", "/api/admin/emails/suppressions/" + encodeURIComponent("manual@ejemplo.cl"), { auth: true });
    assertEq(del.status, 200);
  });

  await check("el dashboard trae el contador de carritos recuperables", async () => {
    const r = await req("GET", "/api/admin/dashboard", { auth: true });
    assertEq(r.status, 200);
    assertEq(typeof r.json.recoverable_carts, "number");
  });

  // ==========================================================
  section("Recompra: precios hasta");
  // ==========================================================
  await check("la migración 008 saca la serie 11 de un trade-in ya guardado", async () => {
    const Database = require("better-sqlite3");
    const sql = fs.readFileSync(path.join(__dirname, "../server/migrations/008_drop_iphone11_tradein.sql"), "utf8");
    const db = new Database(":memory:");
    db.exec(`CREATE TABLE settings (
      key TEXT PRIMARY KEY,
      value TEXT,
      updated_by INTEGER,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`);
    const before = {
      "iPhone 11": { "64GB": 81000, "128GB": 91000 },
      "iPhone 11 Pro": { "64GB": 105000, "128GB": 110000 },
      "iPhone 11 Pro Max": { "64GB": 130000, "128GB": 140000 },
      "iPhone 12": { "64GB": 141000, "128GB": 160000 },
      "iPhone 13 Pro": { "256GB": 315000 },
    };
    db.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('tradein_prices', ?, '2000-01-01 00:00:00')").run(JSON.stringify(before));
    db.exec(sql);
    const row = db.prepare("SELECT value, updated_at FROM settings WHERE key = 'tradein_prices'").get();
    const after = JSON.parse(row.value);
    assert(!Object.prototype.hasOwnProperty.call(after, "iPhone 11"), "quedó el iPhone 11");
    assert(!Object.prototype.hasOwnProperty.call(after, "iPhone 11 Pro"), "quedó el iPhone 11 Pro");
    assert(!Object.prototype.hasOwnProperty.call(after, "iPhone 11 Pro Max"), "quedó el iPhone 11 Pro Max");
    assertEq(after["iPhone 12"]["64GB"], 141000, "no debe pisar un precio editado de otro modelo");
    assertEq(after["iPhone 12"]["128GB"], 160000);
    assertEq(after["iPhone 13 Pro"]["256GB"], 315000);
    assert(row.updated_at !== "2000-01-01 00:00:00", "debería marcar la fila como actualizada");
    const stamped = row.updated_at;
    db.exec(sql);
    const again = db.prepare("SELECT value, updated_at FROM settings WHERE key = 'tradein_prices'").get();
    assertEq(again.value, row.value, "la segunda pasada no debe reescribir el JSON");
    assertEq(again.updated_at, stamped, "la segunda pasada no debe tocar updated_at");
    db.prepare("UPDATE settings SET value = ?, updated_at = '1999-01-01 00:00:00' WHERE key = 'tradein_prices'").run("{not json");
    db.exec(sql);
    const broken = db.prepare("SELECT value, updated_at FROM settings WHERE key = 'tradein_prices'").get();
    assertEq(broken.value, "{not json", "un JSON inválido no se debe tocar");
    assertEq(broken.updated_at, "1999-01-01 00:00:00");
    db.close();
  });

  await check("el seed publica los precios de fábrica, sin la serie 11", async () => {
    const r = await req("GET", "/api/admin/settings/tradein", { auth: true });
    assertEq(r.status, 200);
    assertEq(r.json.isDefault, true, "el seed debería coincidir con fábrica");
    assert(!r.json.prices["iPhone 11"], "fábrica no debe ofrecer iPhone 11");
    assert(!r.json.prices["iPhone 11 Pro"], "fábrica no debe ofrecer iPhone 11 Pro");
    assert(!r.json.prices["iPhone 11 Pro Max"], "fábrica no debe ofrecer iPhone 11 Pro Max");
    assertEq(r.json.prices["iPhone 12"]["64GB"], 140000);
    assertEq(r.json.prices["iPhone 12"]["128GB"], 160000);
    assertEq(r.json.prices["iPhone 13 Pro"]["256GB"], 310000);
    assertEq(r.json.prices["iPhone 17 Pro Max"]["512GB"], 1020000);
    assertEq(Object.keys(r.json.prices).length, 21, "faltan o sobran modelos");
    const data = await req("GET", "/data.js");
    assertEq(data.status, 200);
    const split = data.text.indexOf("window.TRADEIN_PRICES");
    assert(split > 0, "data.js no publica TRADEIN_PRICES");
    const trade = data.text.slice(split);
    assert(!/"iPhone 11"\s*:/.test(trade), "la recompra sigue publicando la serie 11");
    assert(trade.includes('"iPhone 12"'), "data.js no trae la recompra");
    assert(trade.includes("140000"), "data.js no trae el precio sembrado");
    assert(trade.includes("1020000"));
    const products = await req("GET", "/api/admin/products", { auth: true });
    assertEq(products.status, 200);
    const sold = [];
    for (const p of products.json.products || []) {
      for (const m of p.models || []) sold.push(m.name);
    }
    assert(sold.includes("iPhone 11"), "el catálogo de venta no debe perder el iPhone 11");
    assert(sold.includes("iPhone 11 Pro"), "el catálogo de venta no debe perder el iPhone 11 Pro");
    assert(sold.includes("iPhone 11 Pro Max"), "el catálogo de venta no debe perder el iPhone 11 Pro Max");
  });

  await check("PATCH rechaza cero, decimales, formato con puntos y capacidad rara", async () => {
    const cases = [
      { "iPhone 12": { "64GB": 0 } },
      { "iPhone 12": { "64GB": -140000 } },
      { "iPhone 12": { "64GB": 140.5 } },
      { "iPhone 12": { "64GB": "$140.000" } },
      { "iPhone 12": { "64GB": "140.000" } },
      { "iPhone 12": { "grande": 140000 } },
    ];
    for (const prices of cases) {
      const r = await req("PATCH", "/api/admin/settings/tradein", { auth: true, body: { prices } });
      assertEq(r.status, 400, "debería rechazar " + JSON.stringify(prices));
    }
    const still = await req("GET", "/api/admin/settings/tradein", { auth: true });
    assertEq(still.json.prices["iPhone 12"]["64GB"], 140000, "un PATCH inválido no debe pisar lo guardado");
    assert(!still.json.prices["iPhone 11"], "un PATCH inválido no debe reintroducir el iPhone 11");
    assertEq(Object.keys(still.json.prices).length, 21);
  });

  await check("PATCH de un precio se publica en /data.js y conserva el resto", async () => {
    const before = await req("GET", "/api/admin/settings/tradein", { auth: true });
    const prices = JSON.parse(JSON.stringify(before.json.prices));
    prices["iPhone 12"]["64GB"] = 141000;
    const saved = await req("PATCH", "/api/admin/settings/tradein", { auth: true, body: { prices } });
    assertEq(saved.status, 200);
    assertEq(saved.json.isDefault, false);
    assertEq(saved.json.prices["iPhone 12"]["64GB"], 141000);
    assertEq(saved.json.prices["iPhone 12"]["128GB"], 160000);
    assert(!saved.json.prices["iPhone 11"]);
    assert(!saved.json.prices["iPhone 11 Pro"]);
    assert(!saved.json.prices["iPhone 11 Pro Max"]);
    assertEq(saved.json.prices["iPhone 17 Pro Max"]["512GB"], 1020000);
    const data = await req("GET", "/data.js");
    assert(data.text.includes("141000"), "el home no recibió el precio nuevo");
    assert(data.text.includes("1020000"), "se perdió otro modelo al guardar");
    const audit = await req("GET", "/api/admin/audit-log?entity_type=settings", { auth: true });
    const entries = audit.json.entries || audit.json;
    assert(entries.some(e => e.entity_id === "tradein"), "el cambio no quedó en el audit log");
  });

  await check("un editor no puede cambiar la recompra", async () => {
    const created = await req("POST", "/api/admin/users", {
      auth: true,
      body: { email: "editor-verify@iphoneup.cl", password: "editor-verify-pass", name: "Editor", role: "editor" },
    });
    assertEq(created.status, 201, created.json && created.json.error);
    const adminCookie = cookie;
    const res = await fetch(BASE + "/api/admin/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "editor-verify@iphoneup.cl", password: "editor-verify-pass" }),
    });
    assertEq(res.status, 200, "login del editor");
    const setCookie = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get("set-cookie")];
    cookie = setCookie.filter(Boolean).map(c => c.split(";")[0]).join("; ");
    const denied = await req("PATCH", "/api/admin/settings/tradein", { auth: true, body: { prices: {} } });
    assertEq(denied.status, 403);
    const reset = await req("POST", "/api/admin/settings/tradein/reset", { auth: true, body: {} });
    assertEq(reset.status, 403);
    assertEq((await req("PATCH", "/api/admin/settings/mercadopago", { auth: true, body: { accessToken: MP_TOKEN } })).status, 403);
    assertEq((await req("DELETE", "/api/admin/settings/mercadopago", { auth: true })).status, 403);
    const mpRead = await req("GET", "/api/admin/settings/mercadopago", { auth: true });
    assertEq(mpRead.status, 200, "leer Mercado Pago sigue abierto a una sesión válida");
    const read = await req("GET", "/api/admin/settings/tradein", { auth: true });
    assertEq(read.status, 200, "leer sigue abierto a una sesión válida");
    assertEq(read.json.prices["iPhone 12"]["64GB"], 141000, "el 403 no debe haber borrado el precio");
    const catalog = await req("GET", "/api/admin/products", { auth: true });
    const variant = firstVariant(catalog.json.products);
    assert(variant, "el editor no pudo leer variantes");
    const editorSave = await req("POST", "/api/admin/products/variants/" + variant.variant_id + "/stock", {
      auth: true,
      body: { delta: 1, reason: "adjust", note: "editor verify-http" },
    });
    assertEq(editorSave.status, 200, editorSave.json && editorSave.json.error);
    assertEq(editorSave.json.stock, (Number(variant.stock) || 0) + 1, "el editor debería poder ajustar stock");
    cookie = adminCookie;
  });

  await check("guardar vacío apaga el hasta, y reset vuelve a fábrica", async () => {
    const empty = await req("PATCH", "/api/admin/settings/tradein", { auth: true, body: { prices: {} } });
    assertEq(empty.status, 200);
    assertEq(Object.keys(empty.json.prices).length, 0);
    assertEq(empty.json.isDefault, false);
    const blank = await req("GET", "/data.js");
    assert(blank.text.includes("window.TRADEIN_PRICES = {}"), "el home seguiría mostrando precios viejos");
    const reset = await req("POST", "/api/admin/settings/tradein/reset", { auth: true, body: {} });
    assertEq(reset.status, 200);
    assertEq(reset.json.isDefault, true);
    assertEq(reset.json.prices["iPhone 12"]["64GB"], 140000);
    assert(!reset.json.prices["iPhone 11"], "el reset no debe devolver el iPhone 11");
    assert(!reset.json.prices["iPhone 11 Pro"], "el reset no debe devolver el iPhone 11 Pro");
    assert(!reset.json.prices["iPhone 11 Pro Max"], "el reset no debe devolver el iPhone 11 Pro Max");
    assertEq(Object.keys(reset.json.prices).length, 21);
    const data = await req("GET", "/data.js");
    assert(data.text.includes("140000"));
    assert(!data.text.includes("141000"), "quedó el precio de prueba después del reset");
  });

  // ==========================================================
  section("Mercado Pago: credenciales desde el admin");
  // ==========================================================
  await check("GET /settings/mercadopago no filtra secretos y parte en none", async () => {
    const r = await req("GET", "/api/admin/settings/mercadopago", { auth: true });
    assertEq(r.status, 200);
    assertEq(r.json.source, "none");
    assertEq(r.json.accessTokenConfigured, false);
    assert(!("accessToken" in r.json), "el GET no debe devolver accessToken");
    assert(!("publicKey" in r.json), "el GET no debe devolver publicKey");
    assert(!("webhookSecret" in r.json), "el GET no debe devolver webhookSecret");
    const health = await req("GET", "/api/health");
    assertEq(health.json.env.mpConfigured, false);
  });

  await check("el fallback a env se ve en GET y en /api/health, sin filtrar el token", async () => {
    process.env.MP_ACCESS_TOKEN = MP_ENV_TOKEN;
    process.env.MP_PUBLIC_KEY = MP_PUB;
    const r = await req("GET", "/api/admin/settings/mercadopago", { auth: true });
    assertEq(r.status, 200);
    assertEq(r.json.source, "env");
    assertEq(r.json.accessTokenLast4, "9999");
    assertEq(r.json.publicKeyLast4, "5678");
    assert(!r.text.includes(MP_ENV_TOKEN), "el GET filtró el access token de env");
    const health = await req("GET", "/api/health");
    assertEq(health.json.env.mpConfigured, true);
    assert(!health.text.includes(MP_ENV_TOKEN), "health filtró el access token");
    delete process.env.MP_ACCESS_TOKEN;
    delete process.env.MP_PUBLIC_KEY;
  });

  await check("PATCH rechaza TEST- y un token que Mercado Pago no acepta", async () => {
    const testTok = await req("PATCH", "/api/admin/settings/mercadopago", {
      auth: true, body: { accessToken: "TEST-verify-token-0001", publicKey: "TEST-verify-pub-0001" },
    });
    assertEq(testTok.status, 400, "TEST- sin allowTest debería fallar");
    const bad = await req("PATCH", "/api/admin/settings/mercadopago", {
      auth: true, body: { accessToken: MP_TOKEN_BAD, publicKey: MP_PUB, webhookSecret: MP_WH },
    });
    assertEq(bad.status, 400, "un token rechazado por MP no se guarda");
    const still = await req("GET", "/api/admin/settings/mercadopago", { auth: true });
    assertEq(still.json.source, "none");
  });

  await check("PATCH valida contra MP, guarda cifrado y el GET solo muestra last4", async () => {
    const saved = await req("PATCH", "/api/admin/settings/mercadopago", {
      auth: true,
      body: { accessToken: MP_TOKEN, publicKey: MP_PUB, webhookSecret: MP_WH },
    });
    assertEq(saved.status, 200, saved.json && saved.json.error);
    assertEq(saved.json.source, "admin");
    assertEq(saved.json.accessTokenLast4, "1234");
    assertEq(saved.json.publicKeyLast4, "5678");
    assertEq(saved.json.webhookSecretConfigured, true);
    assertEq(saved.json.accountNickname, "IPHONEUPTEST");
    assertEq(saved.json.accountSiteId, "MLC");
    assertEq(saved.json.account && saved.json.account.email, "mp-verify@example.com");
    assert(!saved.text.includes(MP_TOKEN), "el PATCH devolvió el access token");
    assert(!saved.text.includes(MP_PUB), "el PATCH devolvió la public key");
    assert(!saved.text.includes(MP_WH), "el PATCH devolvió el webhook secret");

    const got = await req("GET", "/api/admin/settings/mercadopago", { auth: true });
    assertEq(got.json.source, "admin");
    assertEq(got.json.accessTokenLast4, "1234");
    assert(!got.text.includes(MP_TOKEN), "el GET filtró el access token");
    assert(got.json.updatedBy, "falta updatedBy");

    const db = require("../server/db");
    const row = db.prepare("SELECT value FROM settings WHERE key = 'mp_access_token'").get();
    assert(row && row.value.startsWith("enc:v1:"), "el token no quedó cifrado");
    assert(!row.value.includes(MP_TOKEN), "el token quedó en claro en la DB");
    const settings = require("../server/lib/settings");
    assertEq(settings.decryptSecret(row.value), MP_TOKEN, "el round-trip de cifrado falló");
    assertEq(settings.getMpCredentials().accessToken, MP_TOKEN);
    assertEq(settings.getMpCredentials().source, "admin");

    const health = await req("GET", "/api/health");
    assertEq(health.json.env.mpConfigured, true);
    assertEq(health.json.env.mpWebhookSecretConfigured, true);

    const audit = await req("GET", "/api/admin/audit-log?entity_type=settings", { auth: true });
    const entries = audit.json.entries || audit.json;
    const hit = entries.find(e => e.entity_id === "mercadopago");
    assert(hit, "el cambio de Mercado Pago no quedó en el audit log");
    const dump = JSON.stringify(hit);
    assert(!dump.includes(MP_TOKEN), "el audit log guardó el access token");
    assert(!dump.includes(MP_WH), "el audit log guardó el webhook secret");
  });

  await check("un campo en blanco conserva el valor actual", async () => {
    const saved = await req("PATCH", "/api/admin/settings/mercadopago", {
      auth: true, body: { accessToken: "", publicKey: "", webhookSecret: "" },
    });
    assertEq(saved.status, 200, saved.json && saved.json.error);
    assertEq(saved.json.accessTokenLast4, "1234");
    assertEq(saved.json.publicKeyLast4, "5678");
    const settings = require("../server/lib/settings");
    assertEq(settings.getMpCredentials().webhookSecret, MP_WH);
  });

  await check("con webhook secret el POST sin firma da 401", async () => {
    const r = await req("POST", "/api/mercadopago/webhook?type=payment&data.id=1", { body: { type: "payment", data: { id: 1 } } });
    assertEq(r.status, 401);
  });

  await check("sin SETTINGS_ENCRYPTION_KEY ni SESSION_SECRET no se puede guardar", async () => {
    const settings = require("../server/lib/settings");
    const prevKey = process.env.SETTINGS_ENCRYPTION_KEY;
    const prevSess = process.env.SESSION_SECRET;
    delete process.env.SETTINGS_ENCRYPTION_KEY;
    delete process.env.SESSION_SECRET;
    try {
      let threw = false;
      try { settings.setMpCredentials({ accessToken: MP_TOKEN, allowTest: false }); }
      catch (err) {
        threw = true;
        assert(/SETTINGS_ENCRYPTION_KEY|SESSION_SECRET/.test(err.message), err.message);
      }
      assert(threw, "setMpCredentials debió negarse sin clave de cifrado");
      assertEq(settings.canEncryptMpCredentials(), false);
    } finally {
      process.env.SETTINGS_ENCRYPTION_KEY = prevKey;
      process.env.SESSION_SECRET = prevSess;
    }
  });

  await check("DELETE vuelve a las variables de entorno", async () => {
    process.env.MP_ACCESS_TOKEN = MP_ENV_TOKEN;
    const del = await req("DELETE", "/api/admin/settings/mercadopago", { auth: true });
    assertEq(del.status, 200, del.json && del.json.error);
    assertEq(del.json.source, "env");
    assertEq(del.json.accessTokenLast4, "9999");
    const settings = require("../server/lib/settings");
    assertEq(settings.getMpCredentials().accessToken, MP_ENV_TOKEN);
    const db = require("../server/db");
    assert(!db.prepare("SELECT 1 FROM settings WHERE key = 'mp_access_token'").get(), "quedó el token cifrado");
    delete process.env.MP_ACCESS_TOKEN;
    const none = await req("GET", "/api/admin/settings/mercadopago", { auth: true });
    assertEq(none.json.source, "none");
  });

  // ==========================================================
  section("Páginas y fallbacks");
  // ==========================================================
  await check("/checkout sirve el HTML del checkout con la leyenda de captura", async () => {
    const r = await req("GET", "/checkout");
    assertEq(r.status, 200);
    assert(r.text.includes("co-email-disclosure"), "falta la leyenda de captura de email");
    assert(r.text.includes("co-restored"), "falta el aviso de carro recuperado");
  });
  await check("/admin sigue sirviendo el panel", async () => {
    const r = await req("GET", "/admin");
    assertEq(r.status, 200);
    assert(r.text.includes("adminApp()"), "no parece el HTML del admin");
    assert(r.text.includes("view === 'recompra'"), "falta la sección de recompra");
    assert(r.text.includes("Guardar precios"), "falta el botón de guardar recompra");
    assert(r.text.includes("Volver a variables de entorno"), "falta el botón para revertir Mercado Pago");
    assert(r.text.includes("iphoneup.cl/api/mercadopago/webhook"), "falta la URL del webhook en el panel");
    assert(r.text.includes('<base href="/"'), "falta <base> para que /admin/ cargue JS y CSS");
    assert(r.text.includes('type="button" class="ac-btn-primary" @click="saveStockModal()"'), "Guardar stock no debe ser un submit");
  });
  await check("/admin/ sirve el mismo panel", async () => {
    const r = await req("GET", "/admin/");
    assertEq(r.status, 200);
    assert(r.text.includes("saveStockModal()"), "la barra final no sirve el admin");
    assert(r.text.includes('<base href="/"'), "sin base, /admin/ pide /admin/admin.js");
  });
  await check("una ruta /api desconocida sigue dando 404 JSON", async () => {
    const r = await req("GET", "/api/no-existe");
    assertEq(r.status, 404);
    assertEq(r.json.error, "Not found");
  });
}

main()
  .catch(err => { failures.push(`fatal: ${err.stack || err.message}`); })
  .finally(() => {
    console.log("");
    if (failures.length) {
      console.log(`\x1b[31m✗ ${failures.length} verificación(es) fallaron\x1b[0m (${passed} OK)`);
      for (const f of failures) console.log(`  · ${f}`);
    } else {
      console.log(`\x1b[32m✓ ${passed} verificaciones HTTP OK\x1b[0m — rutas, auth y webhook en su lugar.`);
    }
    try { fs.rmSync(TMP_DIR, { recursive: true, force: true }); } catch {}
    try { if (mpMock) mpMock.close(); } catch {}
    process.exit(failures.length ? 1 : 0);
  });
