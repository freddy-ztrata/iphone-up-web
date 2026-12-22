# Pagos (Mercado Pago) + Envíos (Chilexpress)

Esta guía resume **qué pedirle al cliente**, **qué cambia en Dokploy** y **cómo probar**
la integración de pagos y envíos del sitio.

---

## 1. Credenciales que debes pedirle al cliente

### A) Mercado Pago (Chile)

El cliente debe:

1. Entrar a [https://www.mercadopago.cl/developers/panel/app](https://www.mercadopago.cl/developers/panel/app)
   con su cuenta de Mercado Pago Chile (la que cobra a sus clientes).
2. Crear una aplicación (botón "Crear aplicación") con:
   - Tipo de integración: **Pagos online** → **Checkout Pro**.
3. Una vez creada, en la sección "Credenciales de producción" copiarte:

   | Variable de entorno  | Qué es                          | Formato                                     |
   |----------------------|----------------------------------|---------------------------------------------|
   | `MP_ACCESS_TOKEN`    | Access Token de producción       | `APP_USR-XXXXXXXX-XXXXXX-...` (largo)       |
   | `MP_PUBLIC_KEY`      | Public Key de producción         | `APP_USR-xxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`  |

4. Configurar el **webhook** (notificación de pagos) en el panel:
   - URL: `https://iphoneup.cl/api/mercadopago/webhook`
   - Eventos: marcar **"Pagos"**.

> **Importante:** el `Access Token` es **secreto** y nunca debe aparecer en el frontend.
> Vive solo en el backend.

> Para **sandbox/testing**, MP entrega un par de credenciales `TEST-...`. El panel las
> rechaza salvo que se mande `allowTest`. En producción usa siempre `APP_USR-`.

### Cambiar la cuenta desde el admin

Después del primer deploy, un admin puede reemplazar Access Token, Public Key y
Webhook secret en **Ajustes → Sistema → Mercado Pago**, sin tocar Dokploy:

1. Pegar las credenciales de producción (`APP_USR-…`). Un campo en blanco conserva
   el valor actual.
2. El backend valida el Access Token contra Mercado Pago (`GET /users/me`) **antes**
   de guardar y muestra nickname, email y `site_id` de la cuenta vinculada.
3. Los secretos se guardan cifrados (AES-256-GCM) en la tabla `settings`. El GET
   del admin solo devuelve last4, nunca el valor completo.
4. El cambio aplica en el próximo checkout/webhook: no hace falta reiniciar.
5. **Volver a variables de entorno** borra lo guardado en el panel y retoma
   `MP_ACCESS_TOKEN` / `MP_PUBLIC_KEY` / `MP_WEBHOOK_SECRET`.

Al cambiar de cuenta, los pagos pendientes de la cuenta anterior no se pueden
confirmar: el Access Token nuevo no ve esos pagos.

Webhook a configurar en Mercado Pago:

- URL: `https://iphoneup.cl/api/mercadopago/webhook`
- Evento: **Pagos**

Para cifrar, el servidor necesita `SETTINGS_ENCRYPTION_KEY` o, si falta,
`SESSION_SECRET`. Conviene definir `SETTINGS_ENCRYPTION_KEY` en Dokploy: si más
adelante rotas `SESSION_SECRET` y las credenciales se cifraron con esa clave,
el panel deja de poder leerlas (el fallback a env sigue funcionando).

### B) Chilexpress

El cliente debe:

1. Tener cuenta empresa con Chilexpress (convenio comercial activo).
2. Entrar a [https://developers.chilexpress.cl/](https://developers.chilexpress.cl/) y registrarse
   (puede ser el mismo correo del cliente; queda asociado al convenio).
3. Suscribirse a estos dos productos del portal (suelen estar gratis para sandbox):
   - **Cotizador (Rating)** — para calcular precios de envío
   - **Geo Referencia** — para listar regiones y comunas

4. Una vez suscrito, en "Mi cuenta → Subscriptions" entregarte la
   **Primary key** de cada producto:

   | Variable de entorno              | Qué es                                          |
   |----------------------------------|-------------------------------------------------|
   | `CHILEXPRESS_API_KEY_RATING`     | Subscription Key del producto Cotizador         |
   | `CHILEXPRESS_API_KEY_GEO`        | Subscription Key del producto Geo Referencia    |

5. Confirmar la **comuna y región de origen** del despacho (hoy = Providencia, RM).
   Si el cliente despacha desde otro punto, cambiar:
   ```
   CHILEXPRESS_ORIGIN_COUNTY_CODE=PROV
   CHILEXPRESS_ORIGIN_REGION_CODE=RM
   ```

> Si Chilexpress entrega una sola "subscription-key" para ambos productos, puedes poner el
> mismo valor en las dos variables.

---

## 2. Configurar Dokploy

El sitio **dejó de ser estático**: ahora es una app Node.js (sigue sirviendo los mismos HTML/CSS/JS,
solo que detrás hay un Express que expone `/api/...`).

### En Dokploy:

1. En el proyecto **iphoneup**, ir a **Settings → Build Type**.
2. Cambiar de `Static` → `Dockerfile` (autoselecciona el `Dockerfile` del repo raíz).
3. Quitar el campo **Publish Directory** (ya no aplica).
4. En **Environment Variables**, agregar:
   ```
   PORT=8080
   PUBLIC_URL=https://iphoneup.cl
   MP_ACCESS_TOKEN=APP_USR-...
   MP_PUBLIC_KEY=APP_USR-...
   MP_WEBHOOK_SECRET=...
   SETTINGS_ENCRYPTION_KEY=...   # recomendado; si falta se usa SESSION_SECRET
   CHILEXPRESS_API_KEY_RATING=...
   CHILEXPRESS_API_KEY_GEO=...
   CHILEXPRESS_ORIGIN_COUNTY_CODE=PROV
   CHILEXPRESS_ORIGIN_REGION_CODE=RM
   CHILEXPRESS_ORIGIN_COUNTY_NAME=Providencia
   ```
5. En **Networking / Ports**, exponer **8080** internamente (Traefik mapea al 443).
6. Redeploy.

### Healthcheck

Una vez desplegado, abrir:
```
https://iphoneup.cl/api/health
```
Debe devolver `{"ok":true,"env":{"mpConfigured":true,"chilexpressConfigured":true,...}}`.
Si `mpConfigured` está en `false`, no hay Access Token ni en el panel ni en las env vars.

---

## 3. Desarrollo local

```bash
# Instalar dependencias (una sola vez)
npm install

# Copiar plantilla de variables
cp .env.example .env
# Editar .env con credenciales de SANDBOX/TEST

# Levantar
npm start
# Sitio: http://localhost:8080
# API:   http://localhost:8080/api/health
```

> El backend sirve el sitio estático directamente desde la raíz del repo, así que `python -m http.server`
> ya no es necesario.

---

## 4. Flujo de checkout (end-to-end)

```
[index.html]            → usuario agrega iPhones al carro
[cart drawer]           → click "Continuar al pago" → /checkout.html
[checkout.html]         → form: datos comprador + dirección
                          ↓
                          GET  /api/chilexpress/regions    → llena <select regiones>
                          GET  /api/chilexpress/coverage   → llena <select comunas>
                          POST /api/chilexpress/quote      → muestra opciones de envío
                          ↓
                          POST /api/mercadopago/preference → crea orden + preferencia
                          ↓
                          redirect a init_point (Mercado Pago Checkout Pro)
[mercadopago.com.cl]    → usuario paga (tarjeta, transferencia, etc.)
                          ↓
                          MP redirige a back_urls.success|failure|pending
                          MP llama POST /api/mercadopago/webhook (notificación)
[payment-success.html]  → fetch /api/orders/:id → muestra detalle + WhatsApp CTA
```

---

## 5. Endpoints expuestos

| Método | Ruta                                  | Descripción                                  |
|--------|---------------------------------------|----------------------------------------------|
| GET    | `/api/health`                         | Healthcheck + diagnóstico de credenciales    |
| GET    | `/api/chilexpress/regions`            | Lista de regiones de Chile                   |
| GET    | `/api/chilexpress/coverage?regionCode=RM` | Comunas de una región                    |
| POST   | `/api/chilexpress/quote`              | Cotiza envío (recibe `{destinationCountyCode, items}`) |
| POST   | `/api/mercadopago/preference`         | Crea preferencia y orden                     |
| POST   | `/api/mercadopago/webhook`            | Webhook de notificaciones MP                 |
| GET    | `/api/orders/:id`                     | Detalle de orden (sin datos sensibles)       |

---

## 6. Persistencia de órdenes

Las órdenes se guardan en `server/data/orders.json` (gitignored). Para producción seria,
migrar a una DB real (Postgres, Mongo). El archivo se llena en cada nueva orden y se actualiza
cuando llega el webhook de MP.

Para resetear el archivo: `rm server/data/orders.json` (se recrea solo).

---

## 7. Cosas pendientes / mejoras posibles

- El webhook valida `x-signature` cuando hay webhook secret (panel o `MP_WEBHOOK_SECRET`). Sin secreto el modo sigue siendo permisivo.
- Reemplazar el archivo JSON por DB real cuando el volumen lo justifique.
- Email transaccional al cliente cuando el pago se aprueba (Resend, SendGrid, etc.).
- Hookear emisión automática de etiqueta de envío Chilexpress (API de Generación de OS).
- Migrar a **Payment Brick** (embebido) cuando se quiera evitar el redirect a mercadopago.com.cl.
