import assert from "node:assert/strict";
import test from "node:test";
import { AppError } from "../../../errors/AppError.js";
import { validarRascunhoGrupo } from "../ia.service.js";

test("validarRascunhoGrupo", () => {
  assert.deepEqual(
    validarRascunhoGrupo({
      nome: "Viagem da turma",
      descricao: "Organização das despesas da viagem.",
    }),
    {
      nome: "Viagem da turma",
      descricao: "Organização das despesas da viagem.",
      tarefas: [],
    },
  );

  assert.deepEqual(
    validarRascunhoGrupo({
      nome: "Churrasco",
      descricao: "Churrasco do fim de semana.",
      tarefas: [
        {
          nome: "Comprar carne",
          descricao: "Picanha e linguiça",
          valorTotal: 280.555,
          recorrencia: "nenhuma",
        },
      ],
    }),
    {
      nome: "Churrasco",
      descricao: "Churrasco do fim de semana.",
      tarefas: [
        {
          nome: "Comprar carne",
          descricao: "Picanha e linguiça",
          valorTotal: 280.56,
          recorrencia: "nenhuma",
        },
      ],
    },
  );

  assert.throws(
    () => validarRascunhoGrupo({ nome: "", descricao: "Descrição" }),
    (error: unknown) =>
      error instanceof AppError && error.statusCode === 502,
  );

  assert.throws(
    () =>
      validarRascunhoGrupo({
        nome: "Grupo",
        descricao: "Descrição",
        membros: ["ana@racha.test"],
      }),
    (error: unknown) =>
      error instanceof AppError && error.statusCode === 502,
  );

  assert.throws(
    () =>
      validarRascunhoGrupo({
        nome: "Grupo",
        descricao: "Descrição",
        tarefas: [{ nome: "Item", descricao: "", valorTotal: -10, recorrencia: "nenhuma" }],
      }),
    (error: unknown) =>
      error instanceof AppError && error.statusCode === 502,
  );
});
