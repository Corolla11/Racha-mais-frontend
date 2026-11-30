import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AppError } from "../errors/AppError.js";
import { Prisma } from "../generated/prisma/client.js";

process.env.DATABASE_URL ??= "postgresql://localhost:5432/racha_test";

const { comRetryDeConflito, erroPrismaComCodigo } = await import("./prisma.js");

function criarErroPrisma(code: string) {
  return new Prisma.PrismaClientKnownRequestError(`Erro ${code}`, {
    code,
    clientVersion: "7.0.0",
  });
}

describe("prisma helpers", () => {
  it("erroPrismaComCodigo identifica apenas o código esperado", () => {
    assert.equal(erroPrismaComCodigo(criarErroPrisma("P2034"), "P2034"), true);
    assert.equal(erroPrismaComCodigo(criarErroPrisma("P2025"), "P2034"), false);
    assert.equal(erroPrismaComCodigo(new Error("P2034"), "P2034"), false);
  });

  it("comRetryDeConflito conclui de primeira quando não há conflito", async () => {
    let tentativas = 0;
    const resultado = await comRetryDeConflito(async () => {
      tentativas += 1;
      return "ok";
    });
    assert.equal(resultado, "ok");
    assert.equal(tentativas, 1);
  });

  it("comRetryDeConflito tenta até 3 vezes em P2034 e conclui na 3ª tentativa", async () => {
    let tentativas = 0;
    const resultado = await comRetryDeConflito(async () => {
      tentativas += 1;
      if (tentativas < 3) throw criarErroPrisma("P2034");
      return "recuperado";
    });
    assert.equal(resultado, "recuperado");
    assert.equal(tentativas, 3);
  });

  it("comRetryDeConflito lança AppError 409 após 3 falhas P2034", async () => {
    let tentativas = 0;
    await assert.rejects(
      () =>
        comRetryDeConflito(async () => {
          tentativas += 1;
          throw criarErroPrisma("P2034");
        }, "Conflito de concorrência"),
      (erro: unknown) =>
        erro instanceof AppError &&
        erro.statusCode === 409 &&
        erro.message === "Conflito de concorrência",
    );
    assert.equal(tentativas, 3);
  });

  it("comRetryDeConflito não repete erro diferente de P2034", async () => {
    let tentativas = 0;
    await assert.rejects(
      () =>
        comRetryDeConflito(async () => {
          tentativas += 1;
          throw criarErroPrisma("P2002");
        }),
      (erro: unknown) => erroPrismaComCodigo(erro, "P2002"),
    );
    assert.equal(tentativas, 1);
  });
});
