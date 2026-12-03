import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { AppError } from "../../../errors/AppError.js";
import { StatusAssinaturaPro } from "../../../generated/prisma/enums.js";

process.env.DATABASE_URL ??= "postgresql://localhost:5432/racha_test";

const { prisma } = await import("../../../lib/prisma.js");
const { assinaturaService } = await import("../assinatura.service.js");

const originalTransaction = prisma.$transaction;

function mockTransaction(tx: unknown) {
  Object.defineProperty(prisma, "$transaction", {
    value: async (cb: (client: unknown) => Promise<unknown>) => cb(tx),
    configurable: true,
    writable: true,
  });
}

describe("assinaturaService.processarWebhook", () => {
  afterEach(() => {
    Object.defineProperty(prisma, "$transaction", {
      value: originalTransaction,
      configurable: true,
      writable: true,
    });
  });

  it("ignora evento duplicado de forma idempotente", async () => {
    let updateCalls = 0;
    mockTransaction({
      eventoAbacatePay: { createMany: async () => ({ count: 0 }) },
      assinaturaPro: {
        updateMany: async () => {
          updateCalls += 1;
          return { count: 1 };
        },
      },
    });

    await assinaturaService.processarWebhook({
      id: "evt_duplicado",
      event: "subscription.completed",
      data: { subscription: { id: "sub_1", checkoutId: "chk_1" } },
    });
    assert.equal(updateCalls, 0);
  });

  it("ativa assinatura pendente no evento subscription.completed", async () => {
    let args: unknown = null;
    mockTransaction({
      eventoAbacatePay: { createMany: async () => ({ count: 1 }) },
      assinaturaPro: {
        updateMany: async (payload: unknown) => {
          args = payload;
          return { count: 1 };
        },
      },
    });

    await assinaturaService.processarWebhook({
      id: "evt_ok",
      event: "subscription.completed",
      data: { subscription: { id: "sub_1", checkoutId: "chk_1" } },
    });

    assert.deepEqual(args, {
      where: {
        providerCheckoutId: "chk_1",
        status: StatusAssinaturaPro.PENDENTE,
      },
      data: {
        providerSubscriptionId: "sub_1",
        status: StatusAssinaturaPro.ATIVA,
      },
    });
  });

  it("cancela assinatura no evento subscription.cancelled", async () => {
    let args: unknown = null;
    mockTransaction({
      eventoAbacatePay: { createMany: async () => ({ count: 1 }) },
      assinaturaPro: {
        updateMany: async (payload: unknown) => {
          args = payload;
          return { count: 1 };
        },
      },
    });

    await assinaturaService.processarWebhook({
      id: "evt_cancel",
      event: "subscription.cancelled",
      data: { subscription: { id: "sub_1" } },
    });

    assert.deepEqual(args, {
      where: { providerSubscriptionId: "sub_1" },
      data: { status: StatusAssinaturaPro.CANCELADA },
    });
  });

  it("rejeita subscription.completed sem checkoutId obrigatório", async () => {
    mockTransaction({
      eventoAbacatePay: { createMany: async () => ({ count: 1 }) },
      assinaturaPro: { updateMany: async () => ({ count: 0 }) },
    });

    await assert.rejects(
      () =>
        assinaturaService.processarWebhook({
          id: "evt_invalido",
          event: "subscription.completed",
          data: { subscription: { id: "sub_1" } },
        }),
      (erro: unknown) => erro instanceof AppError && erro.statusCode === 400,
    );
  });

  it("falha com 409 para permitir retry quando checkout pendente ainda não foi salvo", async () => {
    mockTransaction({
      eventoAbacatePay: { createMany: async () => ({ count: 1 }) },
      assinaturaPro: {
        updateMany: async () => ({ count: 0 }),
        findFirst: async () => null,
      },
    });

    await assert.rejects(
      () =>
        assinaturaService.processarWebhook({
          id: "evt_corrida",
          event: "subscription.completed",
          data: { subscription: { id: "sub_1", checkoutId: "chk_1" } },
        }),
      (erro: unknown) => erro instanceof AppError && erro.statusCode === 409,
    );
  });

  it("aceita subscription.completed de forma idempotente quando assinatura já foi ativada via polling", async () => {
    mockTransaction({
      eventoAbacatePay: { createMany: async () => ({ count: 1 }) },
      assinaturaPro: {
        updateMany: async () => ({ count: 0 }),
        findFirst: async () => ({ id: "ass_1" }),
      },
    });

    await assinaturaService.processarWebhook({
      id: "evt_ja_ativa",
      event: "subscription.completed",
      data: { subscription: { id: "sub_1", checkoutId: "chk_1" } },
    });
  });

  it("ativa assinatura pelo externalId quando providerCheckoutId ainda não estava gravado", async () => {
    const chamadas: unknown[] = [];
    mockTransaction({
      eventoAbacatePay: { createMany: async () => ({ count: 1 }) },
      assinaturaPro: {
        updateMany: async (payload: unknown) => {
          chamadas.push(payload);
          return { count: chamadas.length === 1 ? 0 : 1 };
        },
      },
    });

    await assinaturaService.processarWebhook({
      id: "evt_fallback",
      event: "subscription.completed",
      data: {
        subscription: { id: "sub_1", checkoutId: "chk_1", externalId: "ass_1" },
      },
    });

    assert.equal(chamadas.length, 2);
    assert.deepEqual(chamadas[1], {
      where: {
        id: "ass_1",
        status: StatusAssinaturaPro.PENDENTE,
      },
      data: {
        providerCheckoutId: "chk_1",
        providerSubscriptionId: "sub_1",
        status: StatusAssinaturaPro.ATIVA,
      },
    });
  });

  it("ativa assinatura no formato plano data.{id, checkoutId} da AbacatePay v2", async () => {
    let args: unknown = null;
    mockTransaction({
      eventoAbacatePay: { createMany: async () => ({ count: 1 }) },
      assinaturaPro: {
        updateMany: async (payload: unknown) => {
          args = payload;
          return { count: 1 };
        },
      },
    });

    await assinaturaService.processarWebhook({
      id: "evt_v2_flat",
      event: "subscription.completed",
      apiVersion: 2,
      devMode: false,
      data: { id: "sub_v2", checkoutId: "bill_v2", status: "ACTIVE" },
    });

    assert.deepEqual(args, {
      where: {
        providerCheckoutId: "bill_v2",
        status: StatusAssinaturaPro.PENDENTE,
      },
      data: {
        providerSubscriptionId: "sub_v2",
        status: StatusAssinaturaPro.ATIVA,
      },
    });
  });
});
