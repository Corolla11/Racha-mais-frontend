import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AppError } from "../errors/AppError.js";
import { Funcao } from "../generated/prisma/enums.js";

process.env.DATABASE_URL ??= "postgresql://localhost:5432/racha_test";

const { exigirAcessoGrupo } = await import("./grupo-helpers.js");

function dbMock(grupo: unknown) {
  return {
    grupo: {
      findUnique: async () => grupo,
    },
  } as never;
}

describe("exigirAcessoGrupo", () => {
  it("retorna 404 quando grupo não existe", async () => {
    await assert.rejects(
      () => exigirAcessoGrupo("g1", { idUser: "u1", db: dbMock(null) }),
      (err: unknown) => err instanceof AppError && err.statusCode === 404,
    );
  });

  it("retorna 403 quando usuário não participa do grupo", async () => {
    await assert.rejects(
      () =>
        exigirAcessoGrupo("g1", {
          idUser: "u1",
          db: dbMock({ id: "g1", nome: "Viagem", encerradoEm: null, membros: [] }),
        }),
      (err: unknown) => err instanceof AppError && err.statusCode === 403,
    );
  });

  it("retorna 403 com mensagem customizada quando dono=true e usuário é membro comum", async () => {
    await assert.rejects(
      () =>
        exigirAcessoGrupo("g1", {
          idUser: "u1",
          dono: true,
          mensagemDono: "Somente dono pode editar",
          db: dbMock({
            id: "g1",
            nome: "Viagem",
            encerradoEm: null,
            membros: [{ idUser: "u1", idGrupo: "g1", funcao: Funcao.membro }],
          }),
        }),
      (err: unknown) =>
        err instanceof AppError &&
        err.statusCode === 403 &&
        err.message === "Somente dono pode editar",
    );
  });

  it("retorna 409 quando aberto=true e grupo está encerrado", async () => {
    await assert.rejects(
      () =>
        exigirAcessoGrupo("g1", {
          idUser: "u1",
          aberto: true,
          db: dbMock({
            id: "g1",
            nome: "Viagem",
            encerradoEm: new Date("2026-01-01T00:00:00Z"),
            membros: [{ idUser: "u1", idGrupo: "g1", funcao: Funcao.dono }],
          }),
        }),
      (err: unknown) => err instanceof AppError && err.statusCode === 409,
    );
  });

  it("retorna grupo e membro quando todas as exigências são atendidas", async () => {
    const membro = { idUser: "u1", idGrupo: "g1", funcao: Funcao.dono };
    const grupo = { id: "g1", nome: "Viagem", encerradoEm: null, membros: [membro] };
    const res = await exigirAcessoGrupo("g1", {
      idUser: "u1",
      dono: true,
      aberto: true,
      db: dbMock(grupo),
    });
    assert.deepEqual(res, { grupo, membro });
  });
});
