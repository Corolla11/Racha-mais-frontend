import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { AppError } from "../../../errors/AppError.js";
import { Funcao } from "../../../generated/prisma/enums.js";

process.env.DATABASE_URL ??= "postgresql://localhost:5432/racha_test";

const { prisma } = await import("../../../lib/prisma.js");
const { membroService } = await import("../membro.service.js");

function mockProp(obj: object, prop: string, value: unknown) {
  Object.defineProperty(obj, prop, { value, configurable: true, writable: true });
}

const origMembro = { ...prisma.membro };
const origGrupo = { ...prisma.grupo };
const origUser = { ...prisma.user };
const origTx = prisma.$transaction;

const grupoDono = {
  id: "g1",
  nome: "Viagem",
  encerradoEm: null,
  membros: [{ idUser: "dono", idGrupo: "g1", funcao: Funcao.dono }],
};
const grupoMembro = {
  id: "g1",
  nome: "Viagem",
  encerradoEm: null,
  membros: [{ idUser: "m1", idGrupo: "g1", funcao: Funcao.membro }],
};

async function esperarAppError(operacao: () => Promise<unknown>, statusCode: number) {
  await assert.rejects(operacao, (erro: unknown) => {
    assert.ok(erro instanceof AppError);
    assert.equal(erro.statusCode, statusCode);
    return true;
  });
}

describe("membroService", () => {
  afterEach(() => {
    Object.assign(prisma.membro, origMembro);
    Object.assign(prisma.grupo, origGrupo);
    Object.assign(prisma.user, origUser);
    mockProp(prisma, "$transaction", origTx);
  });

  it("retorna 404 ao adicionar usuário inexistente e normaliza e-mail em minúsculas", async () => {
    let emailBuscado: string | undefined;
    mockProp(prisma.grupo, "findUnique", async () => grupoDono);
    mockProp(prisma.user, "findUnique", async ({ where }: { where: { email?: string } }) => {
      emailBuscado = where.email;
      return null;
    });

    await esperarAppError(
      () => membroService.adicionar("dono", "g1", { email: "  NaoExiste@Teste.COM " }),
      404,
    );
    assert.equal(emailBuscado, "naoexiste@teste.com");
  });

  it("rejeita com 409 ao adicionar conta desativada", async () => {
    mockProp(prisma.grupo, "findUnique", async () => grupoDono);
    mockProp(prisma.user, "findUnique", async () => ({
      id: "u-off",
      deletedAt: new Date("2026-01-01T00:00:00Z"),
    }));

    await esperarAppError(
      () => membroService.adicionar("dono", "g1", { email: "off@teste.com" }),
      409,
    );
  });

  it("impede rebaixar o único dono do grupo", async () => {
    let whereCount: unknown = null;
    mockProp(prisma, "$transaction", async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        grupo: { findUnique: async () => grupoDono },
        membro: {
          findUnique: async () => ({ idUser: "dono", idGrupo: "g1", funcao: Funcao.dono }),
          count: async ({ where }: { where: unknown }) => {
            whereCount = where;
            return 1;
          },
        },
      }),
    );

    await esperarAppError(
      () => membroService.atualizarFuncao("dono", "g1", "dono", { funcao: Funcao.membro }),
      409,
    );
    assert.deepEqual(whereCount, {
      idGrupo: "g1",
      funcao: Funcao.dono,
      user: { deletedAt: null },
    });
  });

  it("impede membro comum de remover outro membro", async () => {
    mockProp(prisma, "$transaction", async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        grupo: { findUnique: async () => grupoMembro },
      }),
    );

    await esperarAppError(() => membroService.remover("m1", "g1", "m2"), 403);
  });

  it("permite que membro comum saia do próprio grupo quando não tem tarefas nem cobranças", async () => {
    let deleteCalls = 0;
    mockProp(prisma, "$transaction", async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        grupo: { findUnique: async () => grupoMembro },
        membro: {
          findUnique: async () => ({ idUser: "m1", idGrupo: "g1", funcao: Funcao.membro }),
          delete: async () => {
            deleteCalls += 1;
            return {};
          },
        },
        parte: { count: async () => 0 },
        tarefa: { count: async () => 0 },
      }),
    );

    await membroService.remover("m1", "g1", "m1");
    assert.equal(deleteCalls, 1);
  });

  it("impede remoção/saída de membro com tarefas ou cobranças vinculadas no grupo", async () => {
    const mockRemover = (partes: number, tarefas: number) =>
      mockProp(prisma, "$transaction", async (cb: (tx: unknown) => Promise<unknown>) =>
        cb({
          grupo: { findUnique: async () => grupoMembro },
          membro: {
            findUnique: async () => ({ idUser: "m1", idGrupo: "g1", funcao: Funcao.membro }),
          },
          parte: { count: async () => partes },
          tarefa: { count: async () => tarefas },
        }),
      );

    mockRemover(1, 0);
    await esperarAppError(() => membroService.remover("m1", "g1", "m1"), 409);

    mockRemover(0, 1);
    await esperarAppError(() => membroService.remover("m1", "g1", "m1"), 409);
  });

  it("impede saída do último dono do grupo", async () => {
    let whereCount: unknown = null;
    mockProp(prisma, "$transaction", async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        grupo: { findUnique: async () => grupoDono },
        membro: {
          findUnique: async () => ({ idUser: "dono", idGrupo: "g1", funcao: Funcao.dono }),
          count: async ({ where }: { where: unknown }) => {
            whereCount = where;
            return 1;
          },
        },
      }),
    );

    await esperarAppError(() => membroService.remover("dono", "g1", "dono"), 409);
    assert.deepEqual(whereCount, {
      idGrupo: "g1",
      funcao: Funcao.dono,
      user: { deletedAt: null },
    });
  });

  it("aplica limite de 10 membros no grupo Grátis e 15 quando o grupo tem dono Pro", async () => {
    mockProp(prisma.grupo, "findUnique", async () => grupoDono);
    mockProp(prisma.user, "findUnique", async () => ({
      id: "u-novo",
      deletedAt: null,
    }));

    mockProp(prisma, "$transaction", async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        grupo: { findUnique: async () => grupoDono },
        membro: {
          count: async ({ where }: { where?: { funcao?: Funcao } }) =>
            where?.funcao === Funcao.dono ? 0 : 10,
        },
      }),
    );
    await esperarAppError(
      () => membroService.adicionar("dono", "g1", { email: "novo@teste.com" }),
      409,
    );

    mockProp(prisma, "$transaction", async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        grupo: { findUnique: async () => grupoDono },
        membro: {
          count: async ({ where }: { where?: { funcao?: Funcao } }) =>
            where?.funcao === Funcao.dono ? 1 : 10,
          create: async () => ({ idUser: "u-novo", idGrupo: "g1", funcao: Funcao.membro }),
        },
        notificacao: { createMany: async () => ({ count: 1 }) },
      }),
    );
    const adicionado = await membroService.adicionar("dono", "g1", {
      email: "novo@teste.com",
    });
    assert.equal(adicionado.idUser, "u-novo");

    mockProp(prisma, "$transaction", async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        grupo: { findUnique: async () => grupoDono },
        membro: {
          count: async ({ where }: { where?: { funcao?: Funcao } }) =>
            where?.funcao === Funcao.dono ? 1 : 15,
        },
      }),
    );
    await esperarAppError(
      () => membroService.adicionar("dono", "g1", { email: "novo@teste.com" }),
      409,
    );
  });
});
