// Router admin — monta todos los subrouters bajo /api/admin.
// Las rutas de /auth son públicas; el resto requieren sesión válida.

const express = require("express");
const { requireAuth } = require("../../middleware/auth");

const authRouter = require("./auth");
const productsRouter = require("./products");
const couponsRouter = require("./coupons");
const ordersRouter = require("./orders");
const usersRouter = require("./users");
const auditRouter = require("./audit");
const uploadsRouter = require("./uploads");
const dashboardRouter = require("./dashboard");
const analyticsRouter = require("./analytics");
const settingsRouter = require("./settings");
const cartsRouter = require("./carts");
const emailsRouter = require("./emails");

const router = express.Router();

// Datos privados (costos, clientes, la propia sesión). Sin esto un proxy o el
// navegador pueden reutilizar un GET y el panel parece logueado, mientras el
// POST de stock —que no se cachea— llega sin sesión y responde 401.
router.use((_req, res, next) => {
  res.setHeader("Cache-Control", "private, no-store");
  next();
});

router.use("/auth", authRouter);

// Todo lo demás requiere sesión
router.use(requireAuth);

router.use("/products", productsRouter);
router.use("/coupons", couponsRouter);
router.use("/orders", ordersRouter);
router.use("/users", usersRouter);
router.use("/audit-log", auditRouter);
router.use("/uploads", uploadsRouter);
router.use("/dashboard", dashboardRouter);
router.use("/analytics", analyticsRouter);
router.use("/settings", settingsRouter);
router.use("/carts", cartsRouter);
router.use("/emails", emailsRouter);

module.exports = router;
