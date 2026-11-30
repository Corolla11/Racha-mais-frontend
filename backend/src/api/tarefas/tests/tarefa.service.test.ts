import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { AppError, ForbiddenError } from "../../../errors/AppError.js";
import { Prisma } from "../../../generated/prisma/client.js";
import {
  Funcao,
  StatusAndamento,
  TipoNotificacao,
  TipoTarefa,
} from "../../../generated/prisma/enums.js";

process.env.DATABASE_URL ??= "postgresql://localhost:5432/racha_test";

const { prisma } = await import("../../../lib/prisma.js");
const { tarefaService } = await import("../tarefa.service.js");

function mockProp(obj: object, prop: string, value: unknown) {
  Object.defineProperty(obj, prop, { value, configurable: true, writable: true });
}

const origTarefa = { ...prisma.tarefa };
const origGrupo = { ...prisma.grupo };
const origMembro = { ...prisma.membro };
const origTx = prisma.$transaction;

const grupoComDono = {
  id: "g1",
  nome: "Viagem",
  encerradoEm: null,
  membros: [{ idUser: "u1", idGrupo: "g1", funcao: Funcao.dono }],
};

describe("tarefaService", () => {
  afterEach(() => {
    Object.assign(prisma.tarefa, origTarefa);
    Object.assign(prisma.grupo, origGrupo);
    Object.assign(prisma.membro, origMembro);
    mockProp(prisma, "$transaction", origTx);
  });

  it("rejeita atualização quando apenas dataFinal é enviada e fica anterior a dataInicio", async () => {
    mockProp(prisma, "$transaction", async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        tarefa: {
          findUnique: async () => ({
            id: "t1",
            idGrupo: "g1",
            idUser: "u1",
            nome: "Mercado",
            valorTotal: new Prisma.Decimal("100.00"),
            dataInicio: new Date("2026-11-20T10:00:00Z"),
            dataFinal: new Date("2026-11-25T10:00:00Z"),
          }),
        },
        grupo: { findUnique: async () => grupoComDono },
      }),
    );

    await assert.rejects(
      () =>
        tarefaService.atualizar("u1", "t1", {
          dataFinal: new Date("2026-11-10T10:00:00Z"),
        }),
      (erro: unknown) => erro instanceof AppError && erro.statusCode === 400,
    );
  });

  it("rejeita atualização quando novo valorTotal é menor que a soma das partes", async () => {
    mockProp(prisma, "$transaction", async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        tarefa: {
          findUnique: async () => ({
            id: "t1",
            idGrupo: "g1",
            idUser: "u1",
            nome: "Mercado",
            valorTotal: new Prisma.Decimal("100.00"),
            dataInicio: new Date("2026-11-20T10:00:00Z"),
            dataFinal: new Date("2026-11-25T10:00:00Z"),
          }),
        },
        grupo: { findUnique: async () => grupoComDono },
        parte: {
          aggregate: async () => ({ _sum: { valor: new Prisma.Decimal("100.00") } }),
        },
      }),
    );

    await assert.rejects(
      () => tarefaService.atualizar("u1", "t1", { valorTotal: 50 }),
      (erro: unknown) => erro instanceof AppError && erro.statusCode === 409,
    );
  });

  it("bloqueia membro comum que não criou a tarefa ao atualizar", async () => {
    mockProp(prisma, "$transaction", async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        tarefa: {
          findUnique: async () => ({
            id: "t1",
            idGrupo: "g1",
            idUser: "criador",
            dataInicio: new Date("2026-11-20T10:00:00Z"),
            dataFinal: new Date("2026-11-25T10:00:00Z"),
          }),
        },
        grupo: {
          findUnique: async () => ({
            id: "g1",
            nome: "Viagem",
            encerradoEm: null,
            membros: [{ idUser: "outro-membro", idGrupo: "g1", funcao: Funcao.membro }],
          }),
        },
      }),
    );

    await assert.rejects(
      () => tarefaService.atualizar("outro-membro", "t1", { nome: "Outro" }),
      (erro: unknown) => erro instanceof ForbiddenError,
    );
  });

  it("inclui partes ao listar tarefas do grupo", async () => {
    let queryRecebida: unknown = null;
    mockProp(prisma.grupo, "findUnique", async () => ({
      id: "g1",
      nome: "Viagem",
      encerradoEm: null,
      membros: [{ idUser: "u1", idGrupo: "g1", funcao: Funcao.membro }],
    }));
    mockProp(prisma.tarefa, "findMany", async (args: unknown) => {
      queryRecebida = args;
      return [];
    });

    await tarefaService.listar("u1", { idGrupo: "g1" });
    assert.deepEqual((queryRecebida as { include?: unknown }).include, {
      partes: {
        select: {
          id: true,
          idUser: true,
          valor: true,
          status: true,
          comprovanteKey: true,
          comprovanteNome: true,
          motivoContestacao: true,
        },
      },
    });
  });

  it("sincroniza partes atomicamente dentro de comTransacao ao atualizar e notifica novos participantes", async () => {
    let removidos: string[] = [];
    let criados = 0;
    let notificacoesCobranca: unknown[] = [];
    mockProp(prisma, "$transaction", async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        grupo: { findUnique: async () => grupoComDono },
        membro: { count: async () => 2 },
        user: {
          findMany: async () => [{ id: "u2" }],
        },
        notificacao: {
          createMany: async ({ data }: { data: unknown[] }) => {
            notificacoesCobranca = data;
            return { count: data.length };
          },
        },
        parte: {
          findMany: async () => [
            {
              id: "p1",
              idUser: "u1",
              valor: new Prisma.Decimal("50.00"),
              descricao: "",
              status: StatusAndamento.AGENDADA,
            },
            {
              id: "p-antiga",
              idUser: "u-removido",
              valor: new Prisma.Decimal("50.00"),
              descricao: "",
              status: StatusAndamento.AGENDADA,
            },
          ],
          deleteMany: async ({ where }: { where: { id: { in: string[] } } }) => {
            removidos = where.id.in;
            return { count: 1 };
          },
          update: async () => ({}),
          createManyAndReturn: async ({ data }: { data: { idUser: string; valor: string }[] }) => {
            criados = data.length;
            return data.map((p, idx) => ({ id: `p-nova-${idx}`, idUser: p.idUser, valor: p.valor }));
          },
        },
        tarefa: {
          findUnique: async () => ({
            id: "t1",
            idGrupo: "g1",
            idUser: "u1",
            nome: "Mercado",
            valorTotal: new Prisma.Decimal("100.00"),
            dataInicio: new Date("2026-03-01T00:00:00Z"),
            dataFinal: new Date("2026-03-02T00:00:00Z"),
          }),
          update: async () => ({ id: "t1", partes: [] }),
        },
      }),
    );

    await tarefaService.atualizar("u1", "t1", {
      valorTotal: 80,
      partes: [
        { idUser: "u1", valor: "40.00" },
        { idUser: "u2", valor: "40.00" },
      ],
    });
    assert.deepEqual(removidos, ["p-antiga"]);
    assert.equal(criados, 1);
    assert.equal(notificacoesCobranca.length, 1);
    assert.equal(
      (notificacoesCobranca[0] as { tipo: TipoNotificacao }).tipo,
      TipoNotificacao.COBRANCA_CRIADA,
    );
  });

  it("bloqueia com 409 remoção ou alteração de valor de parte que não está AGENDADA", async () => {
    const mockTx = (partesAtuais: unknown[]) =>
      mockProp(prisma, "$transaction", async (cb: (tx: unknown) => Promise<unknown>) =>
        cb({
          grupo: { findUnique: async () => grupoComDono },
          membro: { count: async () => 1 },
          tarefa: {
            findUnique: async () => ({
              id: "t1",
              idGrupo: "g1",
              idUser: "u1",
              nome: "Mercado",
              valorTotal: new Prisma.Decimal("100.00"),
              dataInicio: new Date("2026-03-01T00:00:00Z"),
              dataFinal: new Date("2026-03-02T00:00:00Z"),
            }),
          },
          parte: { findMany: async () => partesAtuais },
        }),
      );

    mockTx([
      {
        id: "p1",
        idUser: "u2",
        valor: new Prisma.Decimal("50.00"),
        descricao: "",
        status: StatusAndamento.FINALIZADA,
      },
    ]);
    await assert.rejects(
      () => tarefaService.atualizar("u1", "t1", { partes: [] }),
      (err: unknown) => err instanceof AppError && err.statusCode === 409,
    );

    mockTx([
      {
        id: "p1",
        idUser: "u2",
        valor: new Prisma.Decimal("50.00"),
        descricao: "",
        status: StatusAndamento.EM_ANDAMENTO,
      },
    ]);
    await assert.rejects(
      () =>
        tarefaService.atualizar("u1", "t1", {
          partes: [{ idUser: "u2", valor: "40.00" }],
        }),
      (err: unknown) => err instanceof AppError && err.statusCode === 409,
    );
  });

  it("cria tarefa com partes atomicamente e emite notificações de cobrança", async () => {
    let notificacoesTipos: TipoNotificacao[] = [];
    mockProp(prisma, "$transaction", async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        grupo: { findUnique: async () => grupoComDono },
        membro: {
          count: async () => 2,
          findMany: async () => [{ idUser: "u2" }],
        },
        user: {
          findMany: async () => [{ id: "u1" }, { id: "u2" }],
        },
        tarefa: {
          create: async () => ({
            id: "t1",
            nome: "Hotel",
            descricao: "",
            valorTotal: new Prisma.Decimal("100.00"),
            partes: [
              { id: "p1", idUser: "u1", valor: new Prisma.Decimal("50.00") },
              { id: "p2", idUser: "u2", valor: new Prisma.Decimal("50.00") },
            ],
          }),
        },
        notificacao: {
          createMany: async ({ data }: { data: { tipo: TipoNotificacao }[] }) => {
            notificacoesTipos.push(...data.map((d) => d.tipo));
            return { count: data.length };
          },
        },
      }),
    );

    const criada = await tarefaService.criar("u1", {
      idGrupo: "g1",
      nome: "Hotel",
      valorTotal: 100,
      dataInicio: new Date("2026-03-01T00:00:00Z"),
      dataFinal: new Date("2026-03-02T00:00:00Z"),
      tipoTarefa: TipoTarefa.comum,
      partes: [
        { idUser: "u1", valor: "50.00" },
        { idUser: "u2", valor: "50.00" },
      ],
    });
    assert.equal(criada.partes.length, 2);
    assert.ok(notificacoesTipos.includes(TipoNotificacao.TAREFA_CRIADA));
    assert.ok(notificacoesTipos.includes(TipoNotificacao.COBRANCA_CRIADA));
  });

  it("rejeita sync de partes com participante duplicado, soma acima do total ou usuário fora do grupo", async () => {
    const setupTx = (membrosCount = 2) =>
      mockProp(prisma, "$transaction", async (cb: (tx: unknown) => Promise<unknown>) =>
        cb({
          grupo: { findUnique: async () => grupoComDono },
          membro: { count: async () => membrosCount },
          tarefa: {
            findUnique: async () => ({
              id: "t1",
              idGrupo: "g1",
              idUser: "u1",
              nome: "Mercado",
              valorTotal: new Prisma.Decimal("100.00"),
              dataInicio: new Date("2026-03-01T00:00:00Z"),
              dataFinal: new Date("2026-03-02T00:00:00Z"),
            }),
          },
        }),
      );

    setupTx();
    await assert.rejects(
      () =>
        tarefaService.atualizar("u1", "t1", {
          partes: [
            { idUser: "u1", valor: "30.00" },
            { idUser: "u1", valor: "30.00" },
          ],
        }),
      (err: unknown) => err instanceof AppError && err.statusCode === 400,
    );

    setupTx();
    await assert.rejects(
      () =>
        tarefaService.atualizar("u1", "t1", {
          valorTotal: 50,
          partes: [{ idUser: "u1", valor: "60.00" }],
        }),
      (err: unknown) => err instanceof AppError && err.statusCode === 409,
    );

    setupTx(0);
    await assert.rejects(
      () =>
        tarefaService.atualizar("u1", "t1", {
          partes: [{ idUser: "intruso", valor: "20.00" }],
        }),
      (err: unknown) => err instanceof AppError && err.statusCode === 400,
    );
  });

  it("bloqueia exclusão de tarefa com pagamentos em andamento ou confirmados", async () => {
    let deleted = false;
    const mockExcluir = (partesComPagamento: number) =>
      mockProp(prisma, "$transaction", async (cb: (tx: unknown) => Promise<unknown>) =>
        cb({
          grupo: { findUnique: async () => grupoComDono },
          tarefa: {
            findUnique: async () => ({ id: "t1", idGrupo: "g1", idUser: "u1" }),
            delete: async () => {
              deleted = true;
              return {};
            },
          },
          parte: { count: async () => partesComPagamento },
        }),
      );

    mockExcluir(1);
    await assert.rejects(
      () => tarefaService.excluir("u1", "t1"),
      (err: unknown) => err instanceof AppError && err.statusCode === 409,
    );
    assert.equal(deleted, false);

    mockExcluir(0);
    await tarefaService.excluir("u1", "t1");
    assert.equal(deleted, true);
  });
});
