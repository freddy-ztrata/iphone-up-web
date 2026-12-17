// iPhone UP — lógica de la home. Datos en data.js, specs en specs.js.

const CATALOG     = window.CATALOG;
const TESTIMONIALS = window.TESTIMONIALS;
const STATS       = window.STATS;
const FAQS        = window.FAQS;
const fmtCLP      = window.fmtCLP;

// Comisión del medio de pago — configurable/desactivable desde el admin (window.PAY_FEE).
const PAY_FEE = window.PAY_FEE || { rate: 0.035, enabled: true };
const fmtPct = (r) => (r * 100).toLocaleString("es-CL", { maximumFractionDigits: 2 }) + "%";
const payFee = (subtotal) => PAY_FEE.enabled ? Math.round((Number(subtotal) || 0) * PAY_FEE.rate) : 0;

// ---------- State ----------
const state = {
  filter: "all",          // all | new | classic
  cards: {},              // por modelo: { storageIdx }
  cart: window.cartStore.read(),
  cartOpen: false,
  tradeStep: 0,
  tradeModel: "iPhone 13 Pro",
  tradeStorage: "256GB",
  faqOpen: 0,
};

// ---------- Helpers ----------
const $ = (sel, root=document) => root.querySelector(sel);
const $$ = (sel, root=document) => Array.from(root.querySelectorAll(sel));
const el = (tag, attrs={}, children=[]) => {
  const e = document.createElement(tag);
  for (const k in attrs) {
    if (k === "class") e.className = attrs[k];
    else if (k === "style") e.style.cssText = attrs[k];
    else if (k.startsWith("on") && typeof attrs[k] === "function") e.addEventListener(k.slice(2), attrs[k]);
    else if (k === "html") e.innerHTML = attrs[k];
    else e.setAttribute(k, attrs[k]);
  }
  (Array.isArray(children) ? children : [children]).forEach(c => {
    if (c == null || c === false) return;
    e.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
  });
  return e;
};

// ---------- Rendering: Catalog ----------
function visiblePhones() {
  // Cada entrada del catálogo es ahora UN modelo (producto independiente).
  // Solo modelos visibles con al menos una variante vendible.
  const base = CATALOG.filter(p =>
    !p.hidden && Array.isArray(p.storages) && p.storages.length
  );
  let list;
  if (state.filter === "new")          list = base.filter(p => p.id >= 15);
  else if (state.filter === "classic") list = base.filter(p => p.id < 15);
  else                                 list = base;
  // `id` = id de la línea; el sort estable preserva el orden de modelos dentro de cada línea.
  return [...list].sort((a, b) => b.id - a.id);
}

function renderCatalog() {
  const root = $("#catalog-grid");
  root.innerHTML = "";
  visiblePhones().forEach(phone => root.appendChild(renderPhoneCard(phone)));
}

function getCardState(key) {
  if (!state.cards[key]) state.cards[key] = { storageIdx: 0 };
  return state.cards[key];
}

function renderPhoneCard(phone) {
  // Cada card es UN modelo. Su única variación son capacidad × color.
  const cs = getCardState(`${phone.id}:${phone.slug}`);
  // Capacidades distintas.
  const caps = [];
  (phone.storages || []).forEach(v => { if (!caps.includes(v.s)) caps.push(v.s); });
  cs.storageIdx = Math.min(cs.storageIdx, Math.max(0, caps.length - 1));
  const capSel = caps[cs.storageIdx];
  // Variante más barata de esa capacidad (precio "desde").
  const storage = (phone.storages || [])
    .filter(v => v.s === capSel)
    .sort((a, b) => a.p - b.p)[0] || (phone.storages || [])[0] || { s: "", p: 0 };

  const wrap = el("article", { class: "phone-card" });
  const inner = el("div", { class: "phone-card-inner" });

  // glow blob
  inner.appendChild(el("div", { class: "phone-card-glow" }));

  const href = `/producto/${phone.fullSlug}`;

  // image (with Sellado badge if applicable) — clickable
  const imgWrap = el("a", { class: "phone-img", href, "aria-label": `Ver detalle de ${phone.name}` });
  if (phone.sealed) {
    imgWrap.appendChild(el("span", { class: "sealed-badge" }, "SELLADO"));
  }
  imgWrap.appendChild(el("img", { src: phone.img || phone.lineImg, alt: phone.name, loading: "lazy" }));
  inner.appendChild(imgWrap);

  // title (clickable)
  const titleLink = el("a", { class: "phone-title-link", href });
  titleLink.appendChild(el("h3", { class: "phone-title" }, phone.name));
  inner.appendChild(titleLink);
  inner.appendChild(el("div", { class: "phone-meta" },
    `${phone.year} · ${phone.sealed ? "Sellado en caja" : "Seminuevo A+"}`
  ));

  // (sin selector de modelo — cada card ya es un modelo)

  // storage selector (capacidades distintas)
  const ss = el("div", { class: "storage-selector" });
  caps.forEach((cap, i) => {
    const btn = el("button", {
      class: "storage-pill" + (i === cs.storageIdx ? " active" : ""),
      onclick: () => { cs.storageIdx = i; renderCatalog(); },
    }, cap);
    ss.appendChild(btn);
  });
  inner.appendChild(ss);

  // price row
  const priceRow = el("div", { class: "price-row" });
  const priceLeft = el("div");
  priceLeft.appendChild(el("div", { class: "price-label" }, "Desde"));
  priceLeft.appendChild(el("div", { class: "price-value" }, fmtCLP(storage.p)));
  priceRow.appendChild(priceLeft);
  inner.appendChild(priceRow);

  // CTAs row: Ver detalle + Agregar
  const ctaRow = el("div", { class: "card-cta-row" });
  const detailLink = el("a", {
    class: "btn-detail",
    href: `/producto/${phone.fullSlug}?cap=${encodeURIComponent(capSel || "")}`,
  }, "Ver detalle →");
  const addBtn = el("button", {
    class: "btn-add",
    onclick: () => addToCart({ model: phone.name, storage: storage.s, color: storage.color || "", price: storage.p, sealed: phone.sealed, phoneId: phone.id, img: phone.img || phone.lineImg }),
  }, "Agregar");
  ctaRow.appendChild(detailLink);
  ctaRow.appendChild(addBtn);
  inner.appendChild(ctaRow);

  wrap.appendChild(inner);
  return wrap;
}

// ---------- Cart ----------
function addToCart(v) {
  state.cart = window.cartStore.add(v);
  state.cartOpen = true;
  renderCart();
  updateCartBadge();
}
function removeFromCart(i) {
  state.cart = window.cartStore.remove(i);
  renderCart();
  updateCartBadge();
}
function updateCartBadge() {
  const b = $("#cart-count");
  if (state.cart.length > 0) {
    b.textContent = state.cart.length;
    b.style.display = "inline-block";
  } else {
    b.style.display = "none";
  }
}
function renderCart() {
  const overlay = $("#cart-overlay");
  overlay.style.display = state.cartOpen ? "block" : "none";
  const list = $("#cart-list");
  list.innerHTML = "";
  const subtotal = state.cart.reduce((a, v) => a + (Number(v.price) || 0), 0);
  const fee = payFee(subtotal);
  const setMoney = (sel, n) => { const e = $(sel); if (e) e.textContent = fmtCLP(n); };
  const feeRow = $("#cart-commission-row"); if (feeRow) feeRow.style.display = PAY_FEE.enabled ? "" : "none";
  const feePct = $("#cart-fee-pct"); if (feePct) feePct.textContent = fmtPct(PAY_FEE.rate);
  if (state.cart.length === 0) {
    list.appendChild(el("p", { class: "cart-empty" }, "Tu carro está vacío."));
    setMoney("#cart-subtotal", 0); setMoney("#cart-commission", 0); setMoney("#cart-total", 0);
    return;
  }
  state.cart.forEach((v, i) => {
    const item = el("div", { class: "cart-item" }, [
      el("div", { class: "cart-item-name" }, v.model),
      el("div", { class: "cart-item-meta" }, `${v.storage}${v.color ? " · " + v.color : ""} · ${v.sealed ? "Sellado" : "Seminuevo"}`),
      el("div", { class: "cart-item-row" }, [
        el("span", { class: "cart-item-price" }, fmtCLP(v.price)),
        el("button", { class: "cart-item-remove", onclick: () => removeFromCart(i), "aria-label": "Quitar" }, "✕"),
      ]),
    ]);
    list.appendChild(item);
  });
  setMoney("#cart-subtotal", subtotal);
  setMoney("#cart-commission", fee);
  setMoney("#cart-total", subtotal + fee);
}

// ---------- Trade-in ----------
// Precios vivos: window.TRADEIN_PRICES llega en /data.js desde settings
// (admin → Recompra). Si un modelo o capacidad no tiene entero positivo,
// no se ofrece: el cotizador no inventa un "hasta".
function tradeinTable() {
  const src = window.TRADEIN_PRICES;
  if (!src || typeof src !== "object" || Array.isArray(src)) return {};
  const out = {};
  for (const [model, caps] of Object.entries(src)) {
    const name = String(model || "").trim();
    if (!name || !caps || typeof caps !== "object" || Array.isArray(caps)) continue;
    const entry = {};
    for (const [cap, price] of Object.entries(caps)) {
      const label = String(cap || "").trim();
      const n = Number(price);
      if (label && Number.isInteger(n) && n > 0) entry[label] = n;
    }
    if (Object.keys(entry).length) out[name] = entry;
  }
  return out;
}

function tradeModels() {
  return Object.keys(tradeinTable());
}

function tradeStorages() {
  return Object.keys(tradeinTable()[state.tradeModel] || {});
}

function tradeEstimate() {
  const m = tradeinTable()[state.tradeModel];
  if (!m) return null;
  const n = m[state.tradeStorage];
  return Number.isInteger(n) && n > 0 ? n : null;
}

function renderTrade() {
  const root = $("#trade-step");
  if (!root) return;
  root.innerHTML = "";

  const models = tradeModels();
  const prog = $("#trade-progress");
  const stepLabel = $("#trade-step-label");
  const back = $("#trade-back");
  const next = $("#trade-next");

  if (!models.length) {
    if (prog) prog.innerHTML = "";
    if (stepLabel) stepLabel.textContent = "Cotización en tienda";
    root.appendChild(el("h3", { class: "trade-h" }, "Te cotizamos en tienda"));
    root.appendChild(el("p", { class: "trade-hint" }, "Ahora no hay un precio estimado publicado. Escríbenos y te decimos hasta cuánto pagamos por tu iPhone."));
    if (back) back.style.visibility = "hidden";
    if (next) next.textContent = "ESCRIBIR POR WHATSAPP";
    return;
  }

  if (!models.includes(state.tradeModel)) {
    state.tradeModel = models[0];
    state.tradeStorage = tradeStorages()[0] || "";
  }

  // progress: 2 pasos
  if (prog) {
    prog.innerHTML = "";
    for (let i = 0; i < 2; i++) {
      prog.appendChild(el("div", { class: "trade-bar" + (i <= state.tradeStep ? " on" : "") }));
    }
  }
  if (stepLabel) stepLabel.textContent = `Paso ${state.tradeStep + 1} de 2`;

  if (state.tradeStep === 0) {
    root.appendChild(el("h3", { class: "trade-h" }, "¿Qué iPhone tienes?"));
    const sel = el("select", {
      class: "trade-select",
      onchange: e => {
        state.tradeModel = e.target.value;
        // Reset capacity to first available for new model
        const avail = tradeStorages();
        if (!avail.includes(state.tradeStorage)) state.tradeStorage = avail[0];
      },
    });
    models.forEach(m => {
      const o = el("option", { value: m }, m);
      if (m === state.tradeModel) o.selected = true;
      sel.appendChild(o);
    });
    root.appendChild(sel);
    root.appendChild(el("p", { class: "trade-hint" }, "Compramos del 12 al 17 — todas las variantes."));
  } else {
    // Step 2: storage + result on the same view
    root.appendChild(el("h3", { class: "trade-h" }, "Capacidad"));
    const avail = tradeStorages();
    if (!avail.length) {
      root.appendChild(el("p", { class: "trade-hint" }, "Este modelo no tiene un precio publicado. Te lo cotizamos en tienda."));
    } else {
      if (!avail.includes(state.tradeStorage)) state.tradeStorage = avail[0];
      const sg = el("div", { class: "trade-grid-storages" });
      avail.forEach(s => {
        sg.appendChild(el("button", {
          class: "trade-pill" + (state.tradeStorage === s ? " active" : ""),
          onclick: () => { state.tradeStorage = s; renderTrade(); },
        }, s));
      });
      root.appendChild(sg);
    }

    const value = tradeEstimate();
    const wrap = el("div", { class: "trade-result" });
    if (value != null) {
      wrap.appendChild(el("div", { class: "trade-result-label" }, "Te pagamos hasta"));
      wrap.appendChild(el("div", { class: "trade-result-value" }, fmtCLP(value)));
    } else {
      wrap.appendChild(el("div", { class: "trade-result-label" }, "Cotización en tienda"));
      wrap.appendChild(el("div", { class: "trade-result-value" }, "A confirmar"));
    }
    wrap.appendChild(el("div", { class: "trade-result-meta" }, `${state.tradeModel}${state.tradeStorage ? " · " + state.tradeStorage : ""}`));
    wrap.appendChild(el("div", { class: "trade-result-condition" }, [
      el("span", { class: "trc-icon" }, "✦"),
      el("span", {}, value != null
        ? [
            el("strong", {}, "Precio máximo"),
            " — equipo en perfecto estado, con caja y accesorios originales. El valor final se confirma en tienda tras revisión técnica.",
          ]
        : "El valor final se confirma en tienda tras revisión técnica."),
    ]));
    root.appendChild(wrap);
  }

  if (back) back.style.visibility = state.tradeStep > 0 ? "visible" : "hidden";
  if (next) next.textContent = state.tradeStep === 1 ? "AGENDAR EVALUACIÓN" : "CONTINUAR →";
}

// ---------- FAQ ----------
function renderFAQ() {
  const root = $("#faq-list");
  root.innerHTML = "";
  FAQS.forEach((f, i) => {
    const isOpen = state.faqOpen === i;
    const item = el("div", { class: "faq-item" + (isOpen ? " open" : "") });
    const btn = el("button", {
      class: "faq-q",
      onclick: () => { state.faqOpen = isOpen ? -1 : i; renderFAQ(); },
    }, [
      el("span", {}, f.q),
      el("span", { class: "faq-toggle" }, "+"),
    ]);
    item.appendChild(btn);
    if (isOpen) item.appendChild(el("div", { class: "faq-a" }, f.a));
    root.appendChild(item);
  });
}

// ---------- Testimonials & Stats ----------
function renderStats() {
  const root = $("#hero-stats");
  root.innerHTML = "";
  STATS.forEach(s => {
    const d = el("div", { class: "stat" }, [
      el("div", { class: "stat-n" }, s.n),
      el("div", { class: "stat-l" }, s.l),
    ]);
    root.appendChild(d);
  });
}
function renderTestimonials() {
  const root = $("#testi-grid");
  root.innerHTML = "";
  TESTIMONIALS.forEach(t => {
    const c = el("div", { class: "testi-card" }, [
      el("div", { class: "testi-stars" }, "★".repeat(t.rating)),
      el("p", { class: "testi-text" }, `"${t.text}"`),
      el("div", { class: "testi-author" }, [
        el("div", { class: "testi-name" }, t.name),
        el("div", { class: "testi-role" }, t.role),
      ]),
    ]);
    root.appendChild(c);
  });
}

// ---------- Filters ----------
function bindFilters() {
  $$("#catalog-filters .filter-pill").forEach(b => {
    b.addEventListener("click", () => {
      state.filter = b.dataset.filter;
      $$("#catalog-filters .filter-pill").forEach(x => x.classList.toggle("active", x === b));
      renderCatalog();
    });
  });
}

// ---------- Cart bindings ----------
function bindCart() {
  $("#cart-button").addEventListener("click", () => { state.cartOpen = true; renderCart(); });
  $("#cart-overlay").addEventListener("click", e => {
    if (e.target.id === "cart-overlay") { state.cartOpen = false; renderCart(); }
  });
  $("#cart-close").addEventListener("click", () => { state.cartOpen = false; renderCart(); });
}

// ---------- Trade bindings ----------
function bindTrade() {
  $("#trade-back").addEventListener("click", () => { state.tradeStep = Math.max(0, state.tradeStep - 1); renderTrade(); });
  $("#trade-next").addEventListener("click", () => {
    const models = tradeModels();
    if (!models.length || state.tradeStep === 1) {
      // Sin precio publicado no inventamos un "hasta": el mensaje igual agenda.
      const value = tradeEstimate();
      const known = models.includes(state.tradeModel);
      const msg = known
        ? `Hola, quiero vender mi ${state.tradeModel} ${state.tradeStorage}` +
          (value ? ` (estimado hasta ${fmtCLP(value)})` : "") +
          ". ¿Cuándo puedo agendar la evaluación?"
        : "Hola, quiero vender mi iPhone. ¿Hasta cuánto pagan y cuándo puedo agendar la evaluación?";
      if (window.iPhoneUpPixel) window.iPhoneUpPixel.contact();
      window.open(`https://wa.me/56983265824?text=${encodeURIComponent(msg)}`, "_blank");
      return;
    }
    state.tradeStep = Math.min(1, state.tradeStep + 1);
    renderTrade();
  });
}

// ---------- Mobile nav ----------
function bindNav() {
  const burger = $("#nav-burger");
  const drawer = $("#nav-drawer");
  burger.addEventListener("click", () => drawer.classList.toggle("open"));
  $$("#nav-drawer a").forEach(a => a.addEventListener("click", () => drawer.classList.remove("open")));
}

// ---------- Secciones con ruta limpia (/catalogo, /tienda, …) ----------
// Cada sección del home tiene su URL propia para verse bien y aparecer en la
// analítica. Los links navegan sin recargar (scroll suave + history.pushState),
// y al entrar directo a /catalogo se hace scroll a la sección.
const SECTION_BY_PATH = { "/catalogo": "catalogo", "/vende-tu-iphone": "trade-in", "/tienda": "tienda", "/soporte": "faq" };

function scrollToSectionForPath(smooth) {
  const sec = SECTION_BY_PATH[window.location.pathname];
  if (!sec) return;
  const target = document.getElementById(sec);
  if (target) target.scrollIntoView(smooth ? { behavior: "smooth" } : undefined);
}

function bindSectionLinks() {
  $$("a").forEach(a => {
    const href = a.getAttribute("href");
    if (!href || !SECTION_BY_PATH[href]) return;
    a.addEventListener("click", e => {
      e.preventDefault();
      const target = document.getElementById(SECTION_BY_PATH[href]);
      if (target) target.scrollIntoView({ behavior: "smooth" });
      if (window.location.pathname !== href) history.pushState({}, "", href);
      const drawer = $("#nav-drawer");
      if (drawer) drawer.classList.remove("open");
    });
  });
  // Back/forward del navegador entre secciones
  window.addEventListener("popstate", () => scrollToSectionForPath(true));
}

// ---------- Init ----------
document.addEventListener("DOMContentLoaded", () => {
  renderStats();
  renderCatalog();
  bindFilters();
  bindCart();
  bindTrade();
  renderTrade();
  renderFAQ();
  injectFaqSchema();
  renderTestimonials();
  bindNav();
  bindSectionLinks();
  updateCartBadge();
  // Year in footer
  $("#footer-year").textContent = new Date().getFullYear();
  // Si entraron directo a /catalogo, /tienda, etc., posicionar en la sección.
  scrollToSectionForPath(false);
});

// FAQPage structured data (SEO) — generado desde window.FAQS para no duplicar contenido.
function injectFaqSchema() {
  if (!Array.isArray(FAQS) || !FAQS.length) return;
  const data = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: FAQS.map((f) => ({
      "@type": "Question",
      name: f.q,
      acceptedAnswer: { "@type": "Answer", text: f.a },
    })),
  };
  const s = document.createElement("script");
  s.type = "application/ld+json";
  s.textContent = JSON.stringify(data);
  document.head.appendChild(s);
}
