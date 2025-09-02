// scripts/dev-proxy.mjs
import express from "express";
import { createProxyMiddleware as proxy } from "http-proxy-middleware";

const PORT = process.env.DEMO_PORT || 8082;
const app = express();

// /api -> your Node API on 8787
app.use("/api", proxy({
  target: "http://127.0.0.1:8787",
  changeOrigin: true,
  ws: true,
  pathRewrite: { "^/api": "/api" },
  logLevel: "silent",
}));

// /meili -> Meili on 7700 (strip prefix)
app.use("/meili", proxy({
  target: "http://127.0.0.1:7700",
  changeOrigin: true,
  ws: true,
  pathRewrite: { "^/meili": "" },
  logLevel: "silent",
}));

// everything else -> Vite dev on 5173
app.use("/", proxy({
  target: "http://127.0.0.1:5173",
  changeOrigin: true,
  ws: true,
  logLevel: "silent",
}));

app.listen(PORT, () => {
  console.log(`✅ Dev proxy live:  http://localhost:${PORT}`);
  console.log(`• UI   -> 5173`);
  console.log(`• /api -> 8787`);
  console.log(`• /meili -> 7700 (prefix stripped)`);
});

