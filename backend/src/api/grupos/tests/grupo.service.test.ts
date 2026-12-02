import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { AppError } from "../../../errors/AppError.js";
import { Funcao, StatusAssinaturaPro } from "../../../generated/prisma/enums.js";

process.env.DATABASE_URL ??= "postgresql://localhost:5432/racha_test";

const { prisma } = await import("../../../lib/prisma.js");
const { grupoService } = await import("../grupo.service.js");

function mockProp(obj: object, prop: string, value: unknown) {
  Object.defineProperty(obj, prop, { value, configurable: true, writable: true });
}

const origGrupo = { ...prisma.grupo };
const origMembro = { ...prisma.membro };
const origTx = prisma.$transaction;

async function esperarAppError(operacao: () => Promise<unknown>, statusCode: number) {
  await assert.rejects(operacao, (erro: unknown) => {
    assert.ok(erro instanceof AppError);
    assert.equal(erro.statusCode, statusCode);
    return true;
  });
}

describe("grupoService", () => {
  afterEach(() => {
    Object.assign(prisma.grupo, origGrupo);
    Object.assign(prisma.membro, origMembro);
    mockProp(prisma, "$transaction", origTx);
  });

  it("cria grupo com nome e descrição", async () => {
    let recebido: unknown = null;
    mockProp(prisma, "$transaction", async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        assinaturaPro: { findUnique: async () => null },
        grupo: {
          count: async () => 0,
          create: async (args: unknown) => {
            recebido = args;
            return { id: "g1" };
          },
        },
      }),
    );

    await grupoService.criar("u1", { nome: "Viagem Floripa", descricao: "Férias" });
    assert.deepEqual(recebido, {
      data: {
        nome: "Viagem Floripa",
        descricao: "Férias",
        membros: { create: { idUser: "u1", funcao: Funcao.dono } },
      },
    });
  });

  it("aplica limite de 2 grupos ativos para Grátis e 5 para Pro", async () => {
    mockProp(prisma, "$transaction", async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        $executeRaw: async () => 1,
        assinaturaPro: { findUnique: async () => null },
        grupo: { count: async () => 2, create: async () => ({ id: "g3" }) },
      }),
    );
    await esperarAppError(() => grupoService.criar("u1", { nome: "Grupo 3" }), 409);

    mockProp(prisma, "$transaction", async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        $executeRaw: async () => 1,
        assinaturaPro: { findUnique: async () => ({ status: StatusAssinaturaPro.ATIVA }) },
        grupo: { count: async () => 4, create: async () => ({ id: "g5" }) },
      }),
    );
    const criado = await grupoService.criar("u1", { nome: "Grupo 5" });
    assert.deepEqual(criado, { id: "g5" });

    mockProp(prisma, "$transaction", async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        $executeRaw: async () => 1,
        assinaturaPro: { findUnique: async () => ({ status: StatusAssinaturaPro.ATIVA }) },
        grupo: { count: async () => 5, create: async () => ({ id: "g6" }) },
      }),
    );
    await esperarAppError(() => grupoService.criar("u1", { nome: "Grupo 6" }), 409);
  });

  it("retorna 403 ao obter grupo existente do qual o usuário não participa e 404 se não existe", async () => {
    mockProp(prisma.grupo, "findUnique", async ({ where }: { where: { id: string } }) =>
      where.id === "g-existe"
        ? { id: "g-existe", nome: "Viagem", encerradoEm: null, membros: [] }
        : null,
    );

    await esperarAppError(() => grupoService.obter("u1", "g-existe"), 403);
    await esperarAppError(() => grupoService.obter("u1", "g-inexistente"), 404);
  });

  it("bloqueia atualização por membro comum", async () => {
    mockProp(prisma, "$transaction", async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        grupo: {
          findUnique: async ({ select }: { select?: { membros?: { where?: { idUser?: string } } } }) => {
            const idUser = select?.membros?.where?.idUser;
            return {
              id: "g1",
              nome: "Viagem",
              encerradoEm: null,
              membros: [
                {
                  idUser,
                  idGrupo: "g1",
                  funcao: idUser === "u-membro" ? Funcao.membro : Funcao.dono,
                },
              ],
            };
          },
        },
      }),
    );

    await esperarAppError(() => grupoService.atualizar("u-membro", "g1", { nome: "Novo" }), 403);
  });

  it("impede exclusão de grupo com pagamentos e permite encerrar para manter histórico", async () => {
    let deleteCalls = 0;
    let encerradoAtualizado = false;
    mockProp(prisma, "$transaction", async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        parte: {
          count: async ({ where }: { where?: { status?: { in?: unknown; notIn?: unknown } } }) =>
            where?.status?.in ? 1 : 0,
          findMany: async () => [],
        },
        tarefa: { count: async () => 0 },
        grupo: {
          findUnique: async () => ({
            id: "g1",
            nome: "Viagem",
            encerradoEm: null,
            membros: [{ idUser: "u-dono", idGrupo: "g1", funcao: Funcao.dono }],
          }),
          findUniqueOrThrow: async () => ({ id: "g1", encerradoEm: null }),
          update: async ({ data }: { data: { encerradoEm?: Date } }) => {
            encerradoAtualizado = data.encerradoEm instanceof Date;
            return { id: "g1", encerradoEm: data.encerradoEm };
          },
          delete: async () => {
            deleteCalls += 1;
            return {};
          },
        },
      }),
    );

    await esperarAppError(() => grupoService.excluir("u-dono", "g1"), 409);
    assert.equal(deleteCalls, 0);

    const encerrado = await grupoService.encerrar("u-dono", "g1");
    assert.equal(encerradoAtualizado, true);
    assert.equal(encerrado.excluido, false);
  });

  it("exclui o grupo ao encerrar quando nenhum pagamento foi informado ou confirmado", async () => {
    let deleteCalls = 0;
    mockProp(prisma, "$transaction", async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        parte: {
          count: async () => 0,
          findMany: async () => [],
        },
        grupo: {
          findUnique: async () => ({
            id: "g1",
            nome: "Viagem",
            encerradoEm: null,
            membros: [{ idUser: "u-dono", idGrupo: "g1", funcao: Funcao.dono }],
          }),
          findUniqueOrThrow: async () => ({ id: "g1", encerradoEm: null }),
          delete: async () => {
            deleteCalls += 1;
            return {};
          },
        },
      }),
    );

    const res = await grupoService.encerrar("u-dono", "g1");
    assert.deepEqual(res, { id: "g1", excluido: true });
    assert.equal(deleteCalls, 1);

    await grupoService.excluir("u-dono", "g1");
    assert.equal(deleteCalls, 2);
  });

  it("cria grupo e tarefas iniciais atomicamente na mesma transação", async () => {
    let tarefasInseridas: unknown[] = [];
    mockProp(prisma, "$transaction", async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        assinaturaPro: { findUnique: async () => null },
        grupo: {
          count: async () => 0,
          create: async () => ({ id: "g-novo", nome: "Churrasco" }),
        },
        tarefa: {
          createMany: async ({ data }: { data: unknown[] }) => {
            tarefasInseridas = data;
            return { count: data.length };
          },
        },
      }),
    );

    const inicio = new Date("2026-12-02T12:00:00.000Z");
    const fim = new Date("2026-12-09T12:00:00.000Z");
    const grupo = await grupoService.criar("u1", {
      nome: "Churrasco",
      tarefas: [
        {
          nome: "Carne",
          valorTotal: 200,
          dataInicio: inicio,
          dataFinal: fim,
          tipoTarefa: "contribuinte",
          recorrencia: "semanal",
        },
      ],
    });

    assert.equal(grupo.id, "g-novo");
    assert.equal(tarefasInseridas.length, 1);
    assert.equal(
      (tarefasInseridas[0] as { proximaGeracaoEm?: Date }).proximaGeracaoEm,
      fim,
    );
  });

  it("bloqueia encerramento para não-dono e é idempotente quando já encerrado", async () => {
    let updateCalls = 0;
    const jaEncerrado = { id: "g1", encerradoEm: new Date("2026-01-01T00:00:00Z") };
    mockProp(prisma, "$transaction", async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        grupo: {
          findUnique: async ({ select }: { select?: { membros?: { where?: { idUser?: string } } } }) => {
            const idUser = select?.membros?.where?.idUser;
            return {
              id: "g1",
              nome: "Viagem",
              encerradoEm: jaEncerrado.encerradoEm,
              membros: [
                {
                  idUser,
                  idGrupo: "g1",
                  funcao: idUser === "u-membro" ? Funcao.membro : Funcao.dono,
                },
              ],
            };
          },
          findUniqueOrThrow: async () => jaEncerrado,
          update: async () => {
            updateCalls += 1;
            return jaEncerrado;
          },
        },
      }),
    );

    await esperarAppError(() => grupoService.encerrar("u-membro", "g1"), 403);
    const res = await grupoService.encerrar("u-dono", "g1");
    assert.deepEqual(res, { ...jaEncerrado, excluido: false });
    assert.equal(updateCalls, 0);
  });

  it("bloqueia encerramento com 409 quando há tarefas abertas ou partes pendentes", async () => {
    mockProp(prisma, "$transaction", async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        grupo: {
          findUnique: async () => ({
            id: "g1",
            nome: "Viagem",
            encerradoEm: null,
            membros: [{ idUser: "u-dono", idGrupo: "g1", funcao: Funcao.dono }],
          }),
          findUniqueOrThrow: async () => ({ id: "g1", encerradoEm: null }),
        },
        tarefa: { count: async () => 1 },
        parte: {
          count: async ({ where }: { where?: { status?: { in?: unknown } } }) =>
            where?.status?.in ? 1 : 0,
        },
      }),
    );
    await esperarAppError(() => grupoService.encerrar("u-dono", "g1"), 409);

    mockProp(prisma, "$transaction", async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        grupo: {
          findUnique: async () => ({
            id: "g1",
            nome: "Viagem",
            encerradoEm: null,
            membros: [{ idUser: "u-dono", idGrupo: "g1", funcao: Funcao.dono }],
          }),
          findUniqueOrThrow: async () => ({ id: "g1", encerradoEm: null }),
        },
        tarefa: { count: async () => 0 },
        parte: { count: async () => 2 },
      }),
    );
    await esperarAppError(() => grupoService.encerrar("u-dono", "g1"), 409);
  });
});
