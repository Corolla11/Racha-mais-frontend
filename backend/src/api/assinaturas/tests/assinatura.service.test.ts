import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { afterEach, describe, it } from "node:test";
import { AppError } from "../../../errors/AppError.js";
import { CicloPlano, StatusAssinaturaPro } from "../../../generated/prisma/enums.js";

process.env.DATABASE_URL ??= "postgresql://localhost:5432/racha_test";

const { prisma } = await import("../../../lib/prisma.js");
const {
  assinaturaService,
  verificarAssinaturaWebhook,
  verificarSecretWebhook,
} = await import("../assinatura.service.js");

function mockProp(obj: object, prop: string, value: unknown) {
  Object.defineProperty(obj, prop, { value, configurable: true, writable: true });
}

const origAssinatura = { ...prisma.assinaturaPro };
const origTx = prisma.$transaction;
const origFetch = globalThis.fetch;

describe("catálogo e validação do plano Pro", () => {
  it("expõe os preços mensal e anual em centavos e benefícios de limites", () => {
    const beneficiosEsperados = [
      "Até 5 grupos ativos simultâneos (+3 grupos)",
      "Até 15 membros por grupo (+5 membros)",
      "Benefícios aplicados a todos os grupos em que você é dono",
    ];
    assert.deepEqual(assinaturaService.listarPlanos(), [
      {
        id: "pro-mensal",
        nome: "Pro",
        ciclo: "mensal",
        valorCentavos: 490,
        moeda: "BRL",
        beneficios: beneficiosEsperados,
      },
      {
        id: "pro-anual",
        nome: "Pro",
        ciclo: "anual",
        valorCentavos: 4990,
        moeda: "BRL",
        beneficios: beneficiosEsperados,
      },
    ]);
  });
});

describe("assinaturaService.obterDoUsuario", () => {
  afterEach(() => {
    Object.assign(prisma.assinaturaPro, origAssinatura);
    globalThis.fetch = origFetch;
  });

  it("retorna limites Grátis quando não há assinatura ativa e limites Pro quando ATIVA", async () => {
    mockProp(prisma.assinaturaPro, "findUnique", async () => null);
    const gratis = await assinaturaService.obterDoUsuario("u1");
    assert.equal(gratis.isPro, false);
    assert.deepEqual(gratis.limites, { maxGruposAtivos: 2, maxMembrosPorGrupo: 10 });
    assert.equal(gratis.assinatura, null);

    mockProp(prisma.assinaturaPro, "findUnique", async () => ({
      ciclo: CicloPlano.mensal,
      status: StatusAssinaturaPro.ATIVA,
      valorCentavos: 490,
      checkoutUrl: "https://pay.abacate.test/c1",
      providerCheckoutId: "bill_1",
      createdAt: new Date("2026-01-01T00:00:00Z"),
      updatedAt: new Date("2026-01-01T00:00:00Z"),
    }));
    const pro = await assinaturaService.obterDoUsuario("u1");
    assert.equal(pro.isPro, true);
    assert.deepEqual(pro.limites, { maxGruposAtivos: 5, maxMembrosPorGrupo: 15 });
  });

  it("sincroniza assinatura PENDENTE para ATIVA quando AbacatePay já tem assinatura ativa", async () => {
    process.env.ABACATEPAY_API_KEY = "ak_test";
    let chamadasFind = 0;
    mockProp(prisma.assinaturaPro, "findUnique", async () => {
      chamadasFind += 1;
      return {
        ciclo: CicloPlano.mensal,
        status:
          chamadasFind === 1
            ? StatusAssinaturaPro.PENDENTE
            : StatusAssinaturaPro.ATIVA,
        valorCentavos: 490,
        checkoutUrl: "https://pay.abacate.test/bill_1",
        providerCheckoutId: "bill_1",
        createdAt: new Date("2026-01-01T00:00:00Z"),
        updatedAt: new Date("2026-01-01T00:00:00Z"),
      };
    });
    let updateArgs: unknown = null;
    mockProp(prisma.assinaturaPro, "updateMany", async (args: unknown) => {
      updateArgs = args;
      return { count: 1 };
    });
    globalThis.fetch = async (url) => {
      assert.ok(String(url).includes("/subscriptions/list?checkoutId=bill_1"));
      return new Response(
        JSON.stringify({
          success: true,
          data: [{ id: "subs_1", checkoutId: "bill_1", status: "ACTIVE" }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const res = await assinaturaService.obterDoUsuario("u1");
    assert.equal(res.isPro, true);
    assert.equal(res.assinatura?.status, StatusAssinaturaPro.ATIVA);
    assert.deepEqual(updateArgs, {
      where: {
        idUser: "u1",
        status: StatusAssinaturaPro.PENDENTE,
        providerCheckoutId: "bill_1",
      },
      data: {
        status: StatusAssinaturaPro.ATIVA,
        providerSubscriptionId: "subs_1",
      },
    });
  });

  it("limpa checkoutUrl e marca FALHOU quando checkout pendente expirou na AbacatePay", async () => {
    process.env.ABACATEPAY_API_KEY = "ak_test";
    let chamadasFind = 0;
    mockProp(prisma.assinaturaPro, "findUnique", async () => {
      chamadasFind += 1;
      return {
        ciclo: CicloPlano.mensal,
        status:
          chamadasFind === 1
            ? StatusAssinaturaPro.PENDENTE
            : StatusAssinaturaPro.FALHOU,
        valorCentavos: 490,
        checkoutUrl:
          chamadasFind === 1 ? "https://pay.abacate.test/bill_exp" : null,
        providerCheckoutId: "bill_exp",
        createdAt: new Date("2026-01-01T00:00:00Z"),
        updatedAt: new Date("2026-01-01T00:00:00Z"),
      };
    });
    mockProp(prisma.assinaturaPro, "updateMany", async () => ({ count: 1 }));
    globalThis.fetch = async (url) => {
      if (String(url).includes("/subscriptions/list")) {
        return new Response(JSON.stringify({ success: true, data: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({
          success: true,
          data: { id: "bill_exp", status: "EXPIRED" },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const res = await assinaturaService.obterDoUsuario("u1");
    assert.equal(res.isPro, false);
    assert.equal(res.assinatura?.status, StatusAssinaturaPro.FALHOU);
    assert.equal(res.assinatura?.checkoutUrl, null);
  });
});

describe("validação de webhook AbacatePay", () => {
  it("valida o secret configurado sem comparação insegura", () => {
    process.env.ABACATEPAY_WEBHOOK_SECRET = "segredo-de-teste";
    assert.equal(verificarSecretWebhook("segredo-de-teste"), true);
    assert.equal(verificarSecretWebhook("segredo-incorreto"), false);
  });

  it("valida HMAC-SHA256 sobre o corpo bruto", () => {
    const chave = "chave-publica-de-teste";
    const corpo = Buffer.from('{"id":"evt_1","event":"subscription.completed"}');
    process.env.ABACATEPAY_WEBHOOK_PUBLIC_KEY = chave;
    const assinatura = createHmac("sha256", chave)
      .update(corpo)
      .digest("base64");

    assert.equal(verificarAssinaturaWebhook(corpo, assinatura), true);
    assert.equal(verificarAssinaturaWebhook(corpo, "assinatura-invalida"), false);
  });
});

describe("assinaturaService.criarCheckout", () => {
  afterEach(() => {
    Object.assign(prisma.assinaturaPro, origAssinatura);
    mockProp(prisma, "$transaction", origTx);
    globalThis.fetch = origFetch;
  });

  it("reaproveita checkout PENDENTE existente do mesmo ciclo", async () => {
    process.env.ABACATEPAY_PRO_MONTHLY_PRODUCT_ID = "prod_m";
    process.env.ABACATEPAY_RETURN_URL = "https://app.racha.test/retorno";
    process.env.ABACATEPAY_COMPLETION_URL = "https://app.racha.test/ok";

    mockProp(prisma, "$transaction", async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        $executeRaw: async () => 1,
        assinaturaPro: {
          findUnique: async () => ({
            id: "ass-1",
            ciclo: CicloPlano.mensal,
            status: StatusAssinaturaPro.PENDENTE,
            valorCentavos: 490,
            checkoutUrl: "https://pay.abacate.test/c1",
          }),
        },
      }),
    );

    const res = await assinaturaService.criarCheckout("u1", "mensal");
    assert.equal(res.checkoutUrl, "https://pay.abacate.test/c1");
    assert.equal(res.status, StatusAssinaturaPro.PENDENTE);
  });

  it("rejeita divergência de preço (409) e só marca FALHOU quando status ainda é PENDENTE", async () => {
    process.env.ABACATEPAY_API_KEY = "ak_test";
    process.env.ABACATEPAY_PRO_MONTHLY_PRODUCT_ID = "prod_m";
    process.env.ABACATEPAY_RETURN_URL = "https://app.racha.test/retorno";
    process.env.ABACATEPAY_COMPLETION_URL = "https://app.racha.test/ok";

    let whereUpdateMany: unknown = null;
    mockProp(prisma, "$transaction", async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        $executeRaw: async () => 1,
        assinaturaPro: {
          findUnique: async () => null,
          create: async () => ({ id: "ass-1", status: StatusAssinaturaPro.PENDENTE }),
        },
      }),
    );
    mockProp(prisma.assinaturaPro, "updateMany", async ({ where }: { where: unknown }) => {
      whereUpdateMany = where;
      return { count: 1 };
    });

    globalThis.fetch = async (url) => {
      const s = String(url);
      if (s.includes("/subscriptions/create")) {
        return new Response(
          JSON.stringify({
            success: true,
            data: { id: "chk_1", url: "https://pay.abacate.test/chk_1", amount: 999 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({ success: true, data: { id: "chk_1" } }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    await assert.rejects(
      () => assinaturaService.criarCheckout("u1", "mensal"),
      (err: unknown) => err instanceof AppError && err.statusCode === 409,
    );
    assert.deepEqual(whereUpdateMany, {
      idUser: "u1",
      status: StatusAssinaturaPro.PENDENTE,
    });
  });

  it("preserva ATIVA quando webhook ativa antes de gravar providerCheckoutId", async () => {
    process.env.ABACATEPAY_API_KEY = "ak_test";
    process.env.ABACATEPAY_PRO_MONTHLY_PRODUCT_ID = "prod_m";
    process.env.ABACATEPAY_RETURN_URL = "https://app.racha.test/retorno";
    process.env.ABACATEPAY_COMPLETION_URL = "https://app.racha.test/ok";

    let chamadaTx = 0;
    mockProp(prisma, "$transaction", async (cb: (tx: unknown) => Promise<unknown>) => {
      chamadaTx += 1;
      if (chamadaTx === 1) {
        return cb({
          $executeRaw: async () => 1,
          assinaturaPro: {
            findUnique: async () => null,
            create: async () => ({ id: "ass-1", status: StatusAssinaturaPro.PENDENTE }),
          },
        });
      }
      return cb({
        $executeRaw: async () => 1,
        assinaturaPro: {
          updateMany: async () => ({ count: 0 }),
          findUnique: async () => ({
            status: StatusAssinaturaPro.ATIVA,
            ciclo: CicloPlano.mensal,
            valorCentavos: 490,
            checkoutUrl: "https://pay.abacate.test/chk_1",
          }),
        },
      });
    });

    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          success: true,
          data: { id: "chk_1", url: "https://pay.abacate.test/chk_1", amount: 490 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );

    const res = await assinaturaService.criarCheckout("u1", "mensal");
    assert.equal(res.status, StatusAssinaturaPro.ATIVA);
  });
});

describe("assinaturaService.cancelarDoUsuario", () => {
  afterEach(() => {
    mockProp(prisma, "$transaction", origTx);
    globalThis.fetch = origFetch;
  });

  it("cancela assinatura ATIVA do usuário na AbacatePay e atualiza status", async () => {
    process.env.ABACATEPAY_API_KEY = "ak_test";
    let cancelBody: string | null = null;
    mockProp(prisma, "$transaction", async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        $executeRaw: async () => 1,
        assinaturaPro: {
          findUnique: async () => ({
            idUser: "u1",
            status: StatusAssinaturaPro.ATIVA,
            providerSubscriptionId: "sub_1",
          }),
          updateMany: async () => ({ count: 1 }),
        },
      }),
    );
    globalThis.fetch = async (_url, init) => {
      cancelBody = typeof init?.body === "string" ? init.body : null;
      return new Response(
        JSON.stringify({ success: true, data: { id: "sub_1", status: "CANCELLED" } }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const res = await assinaturaService.cancelarDoUsuario("u1");
    assert.equal(cancelBody, JSON.stringify({ id: "sub_1" }));
    assert.deepEqual(res, { status: StatusAssinaturaPro.CANCELADA });
  });

  it("bloqueia com 409 cancelamento de checkout ainda sem providerCheckoutId ou já ativado por webhook", async () => {
    process.env.ABACATEPAY_API_KEY = "ak_test";
    mockProp(prisma, "$transaction", async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        $executeRaw: async () => 1,
        assinaturaPro: {
          findUnique: async () => ({
            idUser: "u1",
            status: StatusAssinaturaPro.PENDENTE,
            providerCheckoutId: null,
          }),
        },
      }),
    );
    await assert.rejects(
      () => assinaturaService.cancelarDoUsuario("u1"),
      (err: unknown) => err instanceof AppError && err.statusCode === 409,
    );

    let chamadaTx = 0;
    mockProp(prisma, "$transaction", async (cb: (tx: unknown) => Promise<unknown>) => {
      chamadaTx += 1;
      if (chamadaTx === 1) {
        return cb({
          $executeRaw: async () => 1,
          assinaturaPro: {
            findUnique: async () => ({
              idUser: "u1",
              status: StatusAssinaturaPro.PENDENTE,
              providerCheckoutId: "chk_1",
            }),
          },
        });
      }
      return cb({
        $executeRaw: async () => 1,
        assinaturaPro: {
          updateMany: async () => ({ count: 0 }),
          findUnique: async () => ({ status: StatusAssinaturaPro.ATIVA }),
        },
      });
    });
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ success: true, data: { id: "chk_1" } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });

    await assert.rejects(
      () => assinaturaService.cancelarDoUsuario("u1"),
      (err: unknown) => err instanceof AppError && err.statusCode === 409,
    );
  });
});
