import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { AppError } from "../../../errors/AppError.js";
import { Funcao } from "../../../generated/prisma/enums.js";

process.env.DATABASE_URL ??= "postgresql://localhost:5432/racha_test";

const { prisma } = await import("../../../lib/prisma.js");
const { conviteService, hashTokenConvite, mascararEmail } = await import(
  "../convite.service.js"
);

function mockProp(obj: object, prop: string, value: unknown) {
  Object.defineProperty(obj, prop, { value, configurable: true, writable: true });
}

const origConvite = { ...prisma.conviteGrupo };
const origMembro = { ...prisma.membro };
const origGrupo = { ...prisma.grupo };
const origUser = { ...prisma.user };
const origTx = prisma.$transaction;

describe("conviteService", () => {
  afterEach(() => {
    Object.assign(prisma.conviteGrupo, origConvite);
    Object.assign(prisma.membro, origMembro);
    Object.assign(prisma.grupo, origGrupo);
    Object.assign(prisma.user, origUser);
    mockProp(prisma, "$transaction", origTx);
  });

  it("mascararEmail oculta parte do usuário e hashTokenConvite gera sha256", () => {
    assert.equal(mascararEmail("ana.silva@racha.test"), "an***@racha.test");
    assert.equal(hashTokenConvite("abc").length, 64);
    assert.notEqual(hashTokenConvite("abc"), "abc");
  });

  it("obterPorToken valida inexistente, aceito, expirado e grupo encerrado", async () => {
    mockProp(prisma.conviteGrupo, "findUnique", async () => null);
    await assert.rejects(
      () => conviteService.obterPorToken("tok-1"),
      (e: unknown) => e instanceof AppError && e.statusCode === 404,
    );

    mockProp(prisma.conviteGrupo, "findUnique", async () => ({
      idGrupo: "g1",
      email: "ana@racha.test",
      expiresAt: new Date(Date.now() + 60_000),
      aceitoEm: new Date(),
      grupo: { nome: "Viagem", encerradoEm: null },
      convidadoPor: { name: "Bruno" },
    }));
    await assert.rejects(
      () => conviteService.obterPorToken("tok-1"),
      (e: unknown) => e instanceof AppError && e.statusCode === 409,
    );

    mockProp(prisma.conviteGrupo, "findUnique", async () => ({
      idGrupo: "g1",
      email: "ana@racha.test",
      expiresAt: new Date(Date.now() - 60_000),
      aceitoEm: null,
      grupo: { nome: "Viagem", encerradoEm: null },
      convidadoPor: { name: "Bruno" },
    }));
    await assert.rejects(
      () => conviteService.obterPorToken("tok-1"),
      (e: unknown) => e instanceof AppError && e.statusCode === 410,
    );

    mockProp(prisma.conviteGrupo, "findUnique", async () => ({
      idGrupo: "g1",
      email: "ana@racha.test",
      expiresAt: new Date(Date.now() + 60_000),
      aceitoEm: null,
      grupo: { nome: "Viagem", encerradoEm: new Date() },
      convidadoPor: { name: "Bruno" },
    }));
    await assert.rejects(
      () => conviteService.obterPorToken("tok-1"),
      (e: unknown) => e instanceof AppError && e.statusCode === 409,
    );
  });

  it("aceitar bloqueia e-mail diferente (403) e cria membro quando válido", async () => {
    mockProp(prisma.conviteGrupo, "findUnique", async () => ({
      id: "c1",
      idGrupo: "g1",
      email: "ana@racha.test",
      expiresAt: new Date(Date.now() + 60_000),
      aceitoEm: null,
      grupo: { nome: "Viagem" },
    }));

    await assert.rejects(
      () => conviteService.aceitar("u2", "outro@racha.test", "tok-1"),
      (e: unknown) => e instanceof AppError && e.statusCode === 403,
    );

    let membroCriado = false;
    mockProp(prisma, "$transaction", async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        $executeRaw: async () => 1,
        grupo: { findUnique: async () => ({ encerradoEm: null }) },
        conviteGrupo: { updateMany: async () => ({ count: 1 }) },
        membro: {
          findUnique: async () => null,
          count: async ({ where }: { where?: { funcao?: Funcao } }) =>
            where?.funcao === Funcao.dono ? 0 : 1,
          create: async () => {
            membroCriado = true;
            return {};
          },
        },
        notificacao: { createMany: async () => ({ count: 1 }) },
      }),
    );

    const res = await conviteService.aceitar("u1", "ANA@racha.test", "tok-1");
    assert.equal(membroCriado, true);
    assert.deepEqual(res, { idGrupo: "g1", nomeGrupo: "Viagem" });
  });

  it("aceitar não chama membro.create quando usuário já participa do grupo", async () => {
    mockProp(prisma.conviteGrupo, "findUnique", async () => ({
      id: "c1",
      idGrupo: "g1",
      email: "ana@racha.test",
      expiresAt: new Date(Date.now() + 60_000),
      aceitoEm: null,
      grupo: { nome: "Viagem" },
    }));

    let membroCreateChamado = false;
    mockProp(prisma, "$transaction", async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        grupo: { findUnique: async () => ({ encerradoEm: null }) },
        conviteGrupo: { updateMany: async () => ({ count: 1 }) },
        membro: {
          findUnique: async () => ({ idUser: "u1" }),
          create: async () => {
            membroCreateChamado = true;
            throw new Error("não deveria chamar create");
          },
        },
        notificacao: { createMany: async () => ({ count: 0 }) },
      }),
    );

    const res = await conviteService.aceitar("u1", "ana@racha.test", "tok-1");
    assert.equal(membroCreateChamado, false);
    assert.deepEqual(res, { idGrupo: "g1", nomeGrupo: "Viagem" });
  });

  it("aceitar rejeita com 409 sem consumir o convite quando o grupo atinge o limite de membros", async () => {
    mockProp(prisma.conviteGrupo, "findUnique", async () => ({
      id: "c1",
      idGrupo: "g1",
      email: "ana@racha.test",
      expiresAt: new Date(Date.now() + 60_000),
      aceitoEm: null,
      grupo: { nome: "Viagem" },
    }));

    let conviteConsumido = false;
    mockProp(prisma, "$transaction", async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        $executeRaw: async () => 1,
        grupo: { findUnique: async () => ({ encerradoEm: null }) },
        membro: {
          findUnique: async () => null,
          count: async ({ where }: { where?: { funcao?: Funcao } }) =>
            where?.funcao === Funcao.dono ? 0 : 10,
        },
        conviteGrupo: {
          updateMany: async () => {
            conviteConsumido = true;
            return { count: 1 };
          },
        },
      }),
    );

    await assert.rejects(
      () => conviteService.aceitar("u1", "ana@racha.test", "tok-1"),
      (e: unknown) => e instanceof AppError && e.statusCode === 409,
    );
    assert.equal(conviteConsumido, false);
  });

  it("criar bloqueia usuário já membro (409) e remove convite órfão se envio de e-mail falhar", async () => {
    const grupoDono = {
      id: "g1",
      nome: "Viagem",
      encerradoEm: null,
      membros: [{ idUser: "dono", idGrupo: "g1", funcao: Funcao.dono }],
    };
    mockProp(prisma.grupo, "findUnique", async () => grupoDono);
    mockProp(prisma.membro, "findUnique", async () => ({ idUser: "u2" }));
    mockProp(prisma.user, "findUnique", async () => ({ id: "u2", deletedAt: null }));

    await assert.rejects(
      () => conviteService.criar("dono", "g1", "u2@racha.test"),
      (e: unknown) => e instanceof AppError && e.statusCode === 409,
    );

    let conviteRemovido = false;
    mockProp(prisma.user, "findUnique", async () => null);
    mockProp(prisma.user, "findUniqueOrThrow", async () => ({ name: "Bruno" }));
    mockProp(prisma.conviteGrupo, "delete", async () => {
      conviteRemovido = true;
      return {};
    });
    mockProp(prisma, "$transaction", async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        membro: {
          count: async ({ where }: { where?: { funcao?: Funcao } }) =>
            where?.funcao === Funcao.dono ? 0 : 1,
        },
        grupo: { findUnique: async () => grupoDono },
        conviteGrupo: {
          upsert: async () => ({
            id: "c-orfao",
            idGrupo: "g1",
            email: "novo@racha.test",
            expiresAt: new Date(),
            createdAt: new Date(),
          }),
        },
      }),
    );

    const oldKey = process.env.RESEND_API_KEY;
    delete process.env.RESEND_API_KEY;
    try {
      await assert.rejects(
        () => conviteService.criar("dono", "g1", "novo@racha.test"),
        (e: unknown) => e instanceof AppError && e.statusCode === 502,
      );
      assert.equal(conviteRemovido, true);
    } finally {
      if (oldKey !== undefined) process.env.RESEND_API_KEY = oldKey;
    }
  });
});
