import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { AppError } from "../../../errors/AppError.js";
import { Prisma } from "../../../generated/prisma/client.js";
import { Funcao, StatusAndamento } from "../../../generated/prisma/enums.js";

process.env.DATABASE_URL ??= "postgresql://localhost:5432/racha_test";

const { prisma } = await import("../../../lib/prisma.js");
const { parteService } = await import("../parte.service.js");

function mockProp(obj: object, prop: string, value: unknown) {
  Object.defineProperty(obj, prop, { value, configurable: true, writable: true });
}

const origTarefa = { ...prisma.tarefa };
const origGrupo = { ...prisma.grupo };
const origMembro = { ...prisma.membro };
const origParte = { ...prisma.parte };
const origTx = prisma.$transaction;

async function esperarAppError(operacao: () => Promise<unknown>, statusCode: number) {
  await assert.rejects(operacao, (erro: unknown) => {
    assert.ok(erro instanceof AppError);
    assert.equal(erro.statusCode, statusCode);
    return true;
  });
}

describe("parteService", () => {
  afterEach(() => {
    Object.assign(prisma.tarefa, origTarefa);
    Object.assign(prisma.grupo, origGrupo);
    Object.assign(prisma.membro, origMembro);
    Object.assign(prisma.parte, origParte);
    mockProp(prisma, "$transaction", origTx);
  });

  it("bloqueia criação de parte por membro comum que não criou a tarefa", async () => {
    mockProp(prisma, "$transaction", async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        $executeRaw: async () => 1,
        tarefa: {
          findUnique: async () => ({
            id: "t1",
            idGrupo: "g1",
            idUser: "criador",
            nome: "Mercado",
            valorTotal: new Prisma.Decimal("100.00"),
          }),
        },
        membro: {
          findUnique: async () => ({
            idUser: "membro-comum",
            idGrupo: "g1",
            funcao: Funcao.membro,
          }),
        },
      }),
    );

    await esperarAppError(
      () => parteService.criar("membro-comum", "t1", { idUser: "membro-comum", valor: "50.00" }),
      403,
    );
  });

  it("rejeita criação quando soma das partes ultrapassa valorTotal da tarefa", async () => {
    mockProp(prisma, "$transaction", async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        $executeRaw: async () => 1,
        tarefa: {
          findUnique: async () => ({
            id: "t1",
            idGrupo: "g1",
            idUser: "criador",
            nome: "Mercado",
            valorTotal: new Prisma.Decimal("100.00"),
          }),
        },
        membro: {
          findUnique: async ({ where }: { where: { idUser_idGrupo: { idUser: string } } }) => ({
            idUser: where.idUser_idGrupo.idUser,
            idGrupo: "g1",
            funcao: where.idUser_idGrupo.idUser === "criador" ? Funcao.dono : Funcao.membro,
          }),
        },
        grupo: { findUnique: async () => ({ encerradoEm: null }) },
        parte: {
          findUnique: async () => null,
          aggregate: async () => ({ _sum: { valor: new Prisma.Decimal("80.00") } }),
        },
      }),
    );

    await esperarAppError(
      () => parteService.criar("criador", "t1", { idUser: "u2", valor: "25.00" }),
      409,
    );
  });

  it("revalida valorTotal da tarefa dentro da transação contra redução concorrente", async () => {
    mockProp(prisma, "$transaction", async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        $executeRaw: async () => 1,
        tarefa: {
          findUnique: async () => ({
            id: "t1",
            idGrupo: "g1",
            idUser: "criador",
            nome: "Mercado",
            valorTotal: new Prisma.Decimal("90.00"),
          }),
        },
        membro: {
          findUnique: async ({ where }: { where: { idUser_idGrupo: { idUser: string } } }) => ({
            idUser: where.idUser_idGrupo.idUser,
            idGrupo: "g1",
            funcao: where.idUser_idGrupo.idUser === "criador" ? Funcao.dono : Funcao.membro,
          }),
        },
        grupo: { findUnique: async () => ({ encerradoEm: null }) },
        parte: {
          findUnique: async () => null,
          aggregate: async () => ({ _sum: { valor: new Prisma.Decimal("80.00") } }),
        },
      }),
    );

    await esperarAppError(
      () => parteService.criar("criador", "t1", { idUser: "u2", valor: "15.00" }),
      409,
    );
  });

  it("rejeita com 409 criação de segunda parte para o mesmo usuário na mesma tarefa", async () => {
    let createChamado = false;
    mockProp(prisma, "$transaction", async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        tarefa: {
          findUnique: async () => ({
            id: "t1",
            idGrupo: "g1",
            idUser: "criador",
            nome: "Mercado",
            valorTotal: new Prisma.Decimal("100.00"),
          }),
        },
        membro: {
          findUnique: async ({ where }: { where: { idUser_idGrupo: { idUser: string } } }) => ({
            idUser: where.idUser_idGrupo.idUser,
            idGrupo: "g1",
            funcao: where.idUser_idGrupo.idUser === "criador" ? Funcao.dono : Funcao.membro,
          }),
        },
        grupo: { findUnique: async () => ({ encerradoEm: null }) },
        parte: {
          findUnique: async () => ({ id: "p-existente" }),
          create: async () => {
            createChamado = true;
            throw new Error("não deveria chamar create");
          },
        },
      }),
    );

    await esperarAppError(
      () => parteService.criar("criador", "t1", { idUser: "u2", valor: "20.00" }),
      409,
    );
    assert.equal(createChamado, false);
  });

  it("permite membro comum informar EM_ANDAMENTO na própria parte e bloqueia FINALIZADA, CANCELADA e outros campos", async () => {
    let updateCalls = 0;
    mockProp(prisma, "$transaction", async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        parte: {
          findUnique: async () => ({
            id: "p1",
            idUser: "u2",
            idTarefa: "t1",
            status: StatusAndamento.AGENDADA,
            tarefa: {
              id: "t1",
              idGrupo: "g1",
              idUser: "criador",
              valorTotal: new Prisma.Decimal("100.00"),
            },
          }),
          update: async () => {
            updateCalls += 1;
            return { id: "p1", status: StatusAndamento.EM_ANDAMENTO };
          },
        },
        membro: {
          findUnique: async () => ({
            idUser: "u2",
            idGrupo: "g1",
            funcao: Funcao.membro,
          }),
        },
        grupo: { findUnique: async () => ({ nome: "Viagem", encerradoEm: null }) },
      }),
    );

    await parteService.atualizar("u2", "p1", { status: StatusAndamento.EM_ANDAMENTO });
    assert.equal(updateCalls, 1);

    await esperarAppError(() => parteService.atualizar("u2", "p1", { status: StatusAndamento.FINALIZADA }), 403);
    await esperarAppError(() => parteService.atualizar("u2", "p1", { status: StatusAndamento.CANCELADA }), 403);
    await esperarAppError(() => parteService.atualizar("u2", "p1", { valor: "10.00" }), 403);
    await esperarAppError(
      () => parteService.atualizar("u3", "p1", { status: StatusAndamento.EM_ANDAMENTO }),
      403,
    );
  });

  it("bloqueia membro comum de alterar parte já finalizada e gestor de alterar/remover parte não agendada", async () => {
    mockProp(prisma, "$transaction", async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        parte: {
          findUnique: async () => ({
            id: "p1",
            idUser: "u2",
            idTarefa: "t1",
            status: StatusAndamento.FINALIZADA,
            tarefa: {
              id: "t1",
              idGrupo: "g1",
              idUser: "criador",
              valorTotal: new Prisma.Decimal("100.00"),
            },
          }),
        },
        membro: {
          findUnique: async ({ where }: { where: { idUser_idGrupo: { idUser: string } } }) => ({
            idUser: where.idUser_idGrupo.idUser,
            idGrupo: "g1",
            funcao: where.idUser_idGrupo.idUser === "criador" ? Funcao.dono : Funcao.membro,
          }),
        },
        grupo: { findUnique: async () => ({ nome: "Viagem", encerradoEm: null }) },
      }),
    );

    await esperarAppError(
      () => parteService.atualizar("u2", "p1", { status: StatusAndamento.EM_ANDAMENTO }),
      409,
    );
    await esperarAppError(
      () => parteService.atualizar("criador", "p1", { status: StatusAndamento.AGENDADA }),
      409,
    );
    await esperarAppError(() => parteService.atualizar("criador", "p1", { valor: "20.00" }), 409);
    await esperarAppError(() => parteService.remover("criador", "p1"), 409);
  });

  it("permite membro comum informar pagamento com comprovanteKey válida e limpar motivoContestacao", async () => {
    let dataRecebida: unknown = null;
    mockProp(prisma, "$transaction", async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        parte: {
          findUnique: async () => ({
            id: "p1",
            idUser: "u2",
            idTarefa: "t1",
            status: StatusAndamento.AGENDADA,
            tarefa: {
              id: "t1",
              idGrupo: "g1",
              idUser: "criador",
              valorTotal: new Prisma.Decimal("100.00"),
            },
          }),
          update: async ({ data }: { data: unknown }) => {
            dataRecebida = data;
            return { id: "p1", status: StatusAndamento.EM_ANDAMENTO };
          },
        },
        membro: {
          findUnique: async () => ({
            idUser: "u2",
            idGrupo: "g1",
            funcao: Funcao.membro,
          }),
        },
        grupo: { findUnique: async () => ({ nome: "Viagem", encerradoEm: null }) },
      }),
    );

    await parteService.atualizar("u2", "p1", {
      status: StatusAndamento.EM_ANDAMENTO,
      comprovanteKey: "comprovantes/p1/recibo.pdf",
      comprovanteNome: "recibo.pdf",
      motivoContestacao: null,
    });

    assert.deepEqual(dataRecebida, {
      status: StatusAndamento.EM_ANDAMENTO,
      comprovanteKey: "comprovantes/p1/recibo.pdf",
      comprovanteNome: "recibo.pdf",
      motivoContestacao: null,
    });
  });
});
