import express from "express";
import { apiReference } from "@scalar/express-api-reference";
import { toNodeHandler } from "better-auth/node";
import { auth } from "./lib/auth.js";
import { openApiSpec } from "./lib/openapi.js";
import { errorHandler } from "./middlewares/errorHandler.js";
import { assinaturaController } from "./api/assinaturas/assinatura.controller.js";
import { routes } from "./routes.js";

const app = express();

app.use((req, res, next) => {
  const origin = req.headers.origin;
  const origensPermitidas = (
    process.env.BETTER_AUTH_TRUSTED_ORIGINS ?? "http://localhost:5173"
  )
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);

  if (origin && origensPermitidas.includes(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    res.setHeader(
      "Access-Control-Allow-Methods",
      "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    );
  }
  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }
  next();
});

app.all("/api/auth/*splat", toNodeHandler(auth));
app.post(
  "/webhooks/abacatepay",
  express.raw({ type: "application/json" }),
  assinaturaController.receberWebhook,
);

app.use(express.json());

if (process.env.NODE_ENV !== "production") {
  app.get("/openapi.json", (_req, res) => {
    res.json(openApiSpec);
  });
  app.use(
    "/reference",
    apiReference({
      sources: [
        { title: "Racha+ API", slug: "racha", url: "/openapi.json" },
        {
          title: "Autenticação (Better Auth)",
          slug: "auth",
          url: "/api/auth/open-api/generate-schema",
        },
      ],
    }),
  );
}

// Centralizador de rotas da aplicação
app.use(routes);

app.use(errorHandler);

export default app;
