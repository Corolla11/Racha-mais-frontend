import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it } from "node:test";

process.env.DATABASE_URL ??= "postgresql://localhost:5432/racha_test";

const { default: app } = await import("./app.js");
const { openApiSpec } = await import("./lib/openapi.js");

describe("Scalar e OpenAPI", () => {
  it("expõe /openapi.json e /reference fora de produção", async () => {
    const server = createServer(app);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;

    try {
      const jsonRes = await fetch(`http://127.0.0.1:${port}/openapi.json`);
      assert.equal(jsonRes.status, 200);
      const spec = (await jsonRes.json()) as {
        paths?: Record<string, {
          get?: { parameters?: { name?: string }[] };
          post?: { requestBody?: { content?: Record<string, { schema?: { properties?: Record<string, unknown> } }> } };
        }>;
      };
      assert.ok(spec.paths?.["/uploads/presign"]);
      assert.ok(spec.paths?.["/internal/cron/lembretes"]);
      assert.ok(spec.paths?.["/webhooks/abacatepay"]);
      assert.ok(
        spec.paths?.["/tarefas"]?.post?.requestBody?.content?.["application/json"]?.schema?.properties?.partes,
      );
      const notifParams = spec.paths?.["/notificacoes"]?.get?.parameters?.map((p) => p.name) ?? [];
      assert.deepEqual(notifParams, ["naoLidas", "pagina", "limite"]);
      assert.equal(Object.keys(spec.paths ?? {}).length, Object.keys(openApiSpec.paths).length);

      const refRes = await fetch(`http://127.0.0.1:${port}/reference`);
      assert.equal(refRes.status, 200);
      const html = await refRes.text();
      assert.match(html, /scalar/i);
    } finally {
      server.close();
    }
  });

  it("aplica CORS apenas para origens em BETTER_AUTH_TRUSTED_ORIGINS", async () => {
    const origTrusted = process.env.BETTER_AUTH_TRUSTED_ORIGINS;
    process.env.BETTER_AUTH_TRUSTED_ORIGINS = "http://localhost:5173";
    const server = createServer(app);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;

    try {
      const okRes = await fetch(`http://127.0.0.1:${port}/health`, {
        method: "OPTIONS",
        headers: { Origin: "http://localhost:5173" },
      });
      assert.equal(okRes.status, 204);
      assert.equal(okRes.headers.get("access-control-allow-origin"), "http://localhost:5173");
      assert.equal(okRes.headers.get("access-control-allow-credentials"), "true");

      const blockedRes = await fetch(`http://127.0.0.1:${port}/health`, {
        method: "OPTIONS",
        headers: { Origin: "https://evil.example" },
      });
      assert.equal(blockedRes.status, 204);
      assert.equal(blockedRes.headers.get("access-control-allow-origin"), null);
    } finally {
      if (origTrusted === undefined) {
        delete process.env.BETTER_AUTH_TRUSTED_ORIGINS;
      } else {
        process.env.BETTER_AUTH_TRUSTED_ORIGINS = origTrusted;
      }
      server.close();
    }
  });
});
