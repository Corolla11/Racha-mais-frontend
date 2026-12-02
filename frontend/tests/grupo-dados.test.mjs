import test from "node:test";
import assert from "node:assert/strict";
import { converterParaVisualizacao, cotasDaTarefa, mapearTarefasDoGrupo } from "../src/lib/grupo-dados.ts";

test("mapearTarefasDoGrupo preserva data/hora no fuso local e mapeia comprovante/contestação", () => {
  const dataLocal = new Date(2026, 10, 25, 22, 30, 0);
  const membros = [
    { id: "u1", nome: "Ana", selecionado: true },
    { id: "u2", nome: "Bruno", selecionado: true },
  ];

  const { mapeadas, novosPagamentos, novasPartes } = mapearTarefasDoGrupo(
    [
      {
        id: "t1",
        idGrupo: "g1",
        idUser: "u1",
        nome: "Mercado",
        descricao: null,
        valorTotal: "100.00",
        dataInicio: dataLocal.toISOString(),
        dataFinal: dataLocal.toISOString(),
        statusAndamento: "EM_ANDAMENTO",
        partes: [
          {
            id: "p1",
            idUser: "u1",
            valor: "50.00",
            status: "FINALIZADA",
            comprovanteKey: "comprovantes/p1/comp.png",
            comprovanteNome: "comp.png",
          },
          {
            id: "p2",
            idUser: "u2",
            valor: "50.00",
            status: "AGENDADA",
            motivoContestacao: "Valor incompleto",
          },
        ],
      },
    ],
    membros,
    "u1",
  );

  assert.equal(mapeadas[0].dataLimite, "2026-11-25");
  assert.equal(mapeadas[0].horario, "22:30");
  assert.equal(mapeadas[0].recorrencia, "nenhuma");
  assert.equal(novasPartes["t1:u1"], "p1");
  assert.deepEqual(novosPagamentos["t1:u1"], {
    status: "confirmado",
    receiptKey: "comprovantes/p1/comp.png",
    receiptName: "comp.png",
  });
  assert.deepEqual(novosPagamentos["t1:u2"], {
    status: "contestado",
    reason: "Valor incompleto",
  });

  const cotas = cotasDaTarefa(mapeadas[0], novosPagamentos);
  assert.equal(cotas.length, 2);
  assert.equal(cotas[0].pago, true);
  assert.equal(cotas[1].pago, false);
});

test("cotasDaTarefa e converterParaVisualizacao preservam valores desiguais vindos da API", () => {
  const membros = [
    { id: "u1", nome: "Ana", selecionado: true },
    { id: "u2", nome: "Bruno", selecionado: true },
  ];
  const { mapeadas, novosPagamentos, novosValores } = mapearTarefasDoGrupo(
    [
      {
        id: "t1",
        idGrupo: "g1",
        idUser: "u1",
        nome: "Jantar",
        descricao: null,
        valorTotal: "100.00",
        dataInicio: "2026-11-25T10:00:00.000Z",
        dataFinal: "2026-11-25T20:00:00.000Z",
        statusAndamento: "EM_ANDAMENTO",
        partes: [
          { id: "p1", idUser: "u1", valor: "70.00", status: "FINALIZADA" },
          { id: "p2", idUser: "u2", valor: "30.00", status: "AGENDADA" },
        ],
      },
    ],
    membros,
    "u1",
  );

  const cotas = cotasDaTarefa(mapeadas[0], novosPagamentos, novosValores);
  assert.equal(cotas[0].valor, 70);
  assert.equal(cotas[1].valor, 30);

  const vis = converterParaVisualizacao(mapeadas[0], novosPagamentos, "Viagem", novosValores);
  assert.equal(vis.participantes[0].valorPago, 70);
  assert.equal(vis.participantes[1].valorPago, 0);
});
