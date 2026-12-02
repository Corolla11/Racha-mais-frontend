import { AppError, ForbiddenError } from "../../errors/AppError.js";
import { Prisma } from "../../generated/prisma/client.js";
import {
  Funcao,
  RecorrenciaTarefa,
  StatusAndamento,
  TipoNotificacao,
  type TipoTarefa,
} from "../../generated/prisma/enums.js";
import { exigirAcessoGrupo } from "../../lib/grupo-helpers.js";
import { comTransacao, erroPrismaComCodigo, prisma } from "../../lib/prisma.js";
import { notificarCobrancasCriadas } from "../notificacoes/notificacao.service.js";

export type ParteSyncDados = {
  idUser: string;
  valor: string;
  descricao?: string;
};

export type CriarTarefaDados = {
  idGrupo: string;
  nome: string;
  descricao?: string;
  valorTotal?: number;
  dataInicio: Date;
  dataFinal: Date;
  tipoTarefa: TipoTarefa;
  statusAndamento?: StatusAndamento;
  recorrencia?: RecorrenciaTarefa;
  partes?: ParteSyncDados[];
};

export function avancarDataRecorrencia(
  base: Date,
  recorrencia: "semanal" | "mensal",
): Date {
  if (recorrencia === "semanal") {
    return new Date(base.getTime() + 7 * 24 * 60 * 60 * 1000);
  }
  const ano = base.getUTCFullYear();
  const mes = base.getUTCMonth() + 1;
  const diaOriginal = base.getUTCDate();
  const ultimoDiaMesAlvo = new Date(Date.UTC(ano, mes + 1, 0)).getUTCDate();
  return new Date(
    Date.UTC(
      ano,
      mes,
      Math.min(diaOriginal, ultimoDiaMesAlvo),
      base.getUTCHours(),
      base.getUTCMinutes(),
      base.getUTCSeconds(),
      base.getUTCMilliseconds(),
    ),
  );
}

const membroPublico = {
  include: { user: { select: { id: true, name: true, image: true } } },
};

const selecaoPartesResumo = {
  id: true,
  idUser: true,
  valor: true,
  status: true,
  comprovanteKey: true,
  comprovanteNome: true,
  motivoContestacao: true,
};

async function exigirPermissaoEdicaoNaTransacao(
  tx: Prisma.TransactionClient,
  idUser: string,
  idTarefa: string,
) {
  const tarefa = await tx.tarefa.findUnique({ where: { id: idTarefa } });
  if (!tarefa) throw new AppError(404, "Tarefa não encontrada");
  const { membro } = await exigirAcessoGrupo(tarefa.idGrupo, {
    idUser,
    aberto: true,
    db: tx,
  });

  if (tarefa.idUser !== membro!.idUser && membro!.funcao !== Funcao.dono) {
    throw new ForbiddenError(
      "Apenas o criador da tarefa ou o dono do grupo pode fazer isso",
    );
  }
  return tarefa;
}

async function validarPartesDaTarefa(
  tx: Pick<Prisma.TransactionClient, "membro">,
  idGrupo: string,
  valorTotal: Prisma.Decimal,
  partes: ParteSyncDados[],
) {
  const idsDesejados = partes.map((p) => p.idUser);
  if (new Set(idsDesejados).size !== idsDesejados.length) {
    throw new AppError(400, "Participantes duplicados nas partes da tarefa");
  }
  const somaPartes = partes.reduce(
    (acc, p) => acc.plus(p.valor),
    new Prisma.Decimal(0),
  );
  if (somaPartes.gt(valorTotal)) {
    throw new AppError(
      409,
      "A soma das partes não pode ultrapassar o valor total da tarefa",
    );
  }
  if (idsDesejados.length > 0) {
    const membrosValidos = await tx.membro.count({
      where: { idGrupo, idUser: { in: idsDesejados } },
    });
    if (membrosValidos !== idsDesejados.length) {
      throw new AppError(
        400,
        "Todos os participantes das partes devem ser membros do grupo",
      );
    }
  }
}

export const tarefaService = {
  async criar(idUser: string, dados: CriarTarefaDados) {
    const { partes, ...dadosTarefa } = dados;

    return comTransacao(async (tx) => {
      const { grupo } = await exigirAcessoGrupo(dados.idGrupo, {
        idUser,
        aberto: true,
        db: tx,
      });

      if (partes && partes.length > 0) {
        await validarPartesDaTarefa(
          tx,
          dados.idGrupo,
          new Prisma.Decimal(dadosTarefa.valorTotal ?? 0),
          partes,
        );
      }

      const recorrencia = dadosTarefa.recorrencia ?? RecorrenciaTarefa.nenhuma;
      const proximaGeracaoEm =
        recorrencia === RecorrenciaTarefa.nenhuma ? null : dadosTarefa.dataFinal;

      const tarefa = await tx.tarefa.create({
        data: {
          ...dadosTarefa,
          recorrencia,
          proximaGeracaoEm,
          idUser,
          ...(partes && partes.length > 0
            ? {
                partes: {
                  create: partes.map((p) => ({
                    idUser: p.idUser,
                    idGrupo: dados.idGrupo,
                    descricao: p.descricao ?? "",
                    valor: p.valor,
                  })),
                },
              }
            : {}),
        },
        include: { partes: { select: selecaoPartesResumo } },
      });

      const membros = await tx.membro.findMany({
        where: {
          idGrupo: dados.idGrupo,
          idUser: { not: idUser },
          user: { notificarDespesas: true },
        },
        select: { idUser: true },
      });
      const valorTotal = Number(tarefa.valorTotal);
      const detalhes = [
        `A tarefa "${tarefa.nome}" foi criada no grupo "${grupo.nome}".`,
        tarefa.descricao ? tarefa.descricao : undefined,
        valorTotal > 0
          ? `Valor total: ${valorTotal.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}.`
          : undefined,
      ]
        .filter(Boolean)
        .join(" ");

      if (membros.length > 0) {
        await tx.notificacao.createMany({
          data: membros.map(({ idUser: idDestinatario }) => ({
            idUser: idDestinatario,
            tipo: TipoNotificacao.TAREFA_CRIADA,
            titulo: "Nova tarefa no grupo",
            mensagem: detalhes,
            idGrupo: dados.idGrupo,
            idTarefa: tarefa.id,
            chaveEvento: `tarefa-criada:${tarefa.id}:${idDestinatario}`,
          })),
          skipDuplicates: true,
        });
      }

      if (tarefa.partes.length > 0) {
        await notificarCobrancasCriadas(tx, {
          idGrupo: dados.idGrupo,
          idTarefa: tarefa.id,
          nomeTarefa: tarefa.nome,
          partes: tarefa.partes,
        });
      }

      return tarefa;
    });
  },

  async listar(
    idUser: string,
    filtros: Partial<Pick<CriarTarefaDados, "idGrupo" | "tipoTarefa" | "statusAndamento">>,
  ) {
    if (filtros.idGrupo) await exigirAcessoGrupo(filtros.idGrupo, { idUser });

    return prisma.tarefa.findMany({
      where: { ...filtros, grupo: { membros: { some: { idUser } } } },
      include: { partes: { select: selecaoPartesResumo } },
      orderBy: [{ dataFinal: "asc" }, { createdAt: "desc" }],
    });
  },

  async obter(idUser: string, idTarefa: string) {
    const tarefa = await prisma.tarefa.findUniqueOrThrow({
      where: { id: idTarefa },
      include: {
        membro: membroPublico,
        partes: { include: { membro: membroPublico } },
      },
    });
    await exigirAcessoGrupo(tarefa.idGrupo, { idUser });
    return tarefa;
  },

  async atualizar(
    idUser: string,
    idTarefa: string,
    dados: Partial<Omit<CriarTarefaDados, "idGrupo">>,
  ) {
    const { partes, ...dadosTarefa } = dados;

    return comTransacao(async (tx) => {
      const tarefaAtual = await exigirPermissaoEdicaoNaTransacao(
        tx,
        idUser,
        idTarefa,
      );

      const dataInicio = dadosTarefa.dataInicio ?? tarefaAtual.dataInicio;
      const dataFinal = dadosTarefa.dataFinal ?? tarefaAtual.dataFinal;
      if (dataFinal < dataInicio) {
        throw new AppError(
          400,
          "A data final deve ser igual ou posterior à data inicial",
        );
      }

      const recorrenciaAtual = tarefaAtual.recorrencia ?? RecorrenciaTarefa.nenhuma;
      const recorrenciaFinal = dadosTarefa.recorrencia ?? recorrenciaAtual;
      const statusFinal = dadosTarefa.statusAndamento ?? tarefaAtual.statusAndamento;
      const dadosUpdate: typeof dadosTarefa & { proximaGeracaoEm?: Date | null } = {
        ...dadosTarefa,
      };
      if (
        dadosTarefa.recorrencia !== undefined ||
        (recorrenciaAtual !== RecorrenciaTarefa.nenhuma &&
          (dadosTarefa.dataFinal !== undefined ||
            dadosTarefa.statusAndamento === StatusAndamento.CANCELADA))
      ) {
        if (
          recorrenciaFinal === RecorrenciaTarefa.nenhuma ||
          statusFinal === StatusAndamento.CANCELADA
        ) {
          dadosUpdate.proximaGeracaoEm = null;
        } else if (
          dadosTarefa.recorrencia !== undefined ||
          tarefaAtual.proximaGeracaoEm !== null
        ) {
          dadosUpdate.proximaGeracaoEm = dataFinal;
        }
      }

      if (partes !== undefined) {
        const valorTotalFinal = new Prisma.Decimal(
          dadosTarefa.valorTotal ?? tarefaAtual.valorTotal,
        );
        await validarPartesDaTarefa(
          tx,
          tarefaAtual.idGrupo,
          valorTotalFinal,
          partes,
        );

        const atuais = await tx.parte.findMany({
          where: { idTarefa },
          select: {
            id: true,
            idUser: true,
            valor: true,
            descricao: true,
            status: true,
          },
        });
        const desejadosPorUser = new Map(partes.map((p) => [p.idUser, p]));
        const idsAtuais = new Set(atuais.map((p) => p.idUser));

        const paraRemover = atuais.filter(
          (p) => !desejadosPorUser.has(p.idUser),
        );
        if (paraRemover.some((p) => p.status !== StatusAndamento.AGENDADA)) {
          throw new AppError(
            409,
            "Não é possível remover partes que já estão em andamento, finalizadas ou canceladas",
          );
        }

        const atualizacoes: Promise<unknown>[] = [];
        for (const p of atuais) {
          const novo = desejadosPorUser.get(p.idUser);
          if (!novo) continue;
          const valorMudou = !p.valor.equals(novo.valor);
          if (valorMudou && p.status !== StatusAndamento.AGENDADA) {
            throw new AppError(
              409,
              "Não é possível alterar o valor de partes que já estão em andamento, finalizadas ou canceladas",
            );
          }
          const descricaoMudou =
            novo.descricao !== undefined && novo.descricao !== p.descricao;
          if (valorMudou || descricaoMudou) {
            atualizacoes.push(
              tx.parte.update({
                where: { id: p.id },
                data: {
                  valor: novo.valor,
                  ...(novo.descricao !== undefined
                    ? { descricao: novo.descricao }
                    : {}),
                },
              }),
            );
          }
        }

        if (paraRemover.length > 0) {
          await tx.parte.deleteMany({
            where: { id: { in: paraRemover.map((p) => p.id) } },
          });
        }
        if (atualizacoes.length > 0) {
          await Promise.all(atualizacoes);
        }

        const paraCriar = partes.filter((p) => !idsAtuais.has(p.idUser));
        if (paraCriar.length > 0) {
          const criadas = await tx.parte.createManyAndReturn({
            data: paraCriar.map((p) => ({
              idUser: p.idUser,
              idGrupo: tarefaAtual.idGrupo,
              idTarefa,
              descricao: p.descricao ?? "",
              valor: p.valor,
            })),
            select: { id: true, idUser: true, valor: true },
          });
          await notificarCobrancasCriadas(tx, {
            idGrupo: tarefaAtual.idGrupo,
            idTarefa,
            nomeTarefa: dadosTarefa.nome ?? tarefaAtual.nome,
            partes: criadas,
          });
        }

        return tx.tarefa.update({
          where: { id: idTarefa },
          data: dadosUpdate,
          include: { partes: { select: selecaoPartesResumo } },
        });
      }

      if (dadosTarefa.valorTotal !== undefined) {
        const novoValorTotal = new Prisma.Decimal(dadosTarefa.valorTotal);
        const { _sum } = await tx.parte.aggregate({
          where: { idTarefa },
          _sum: { valor: true },
        });
        const somaAtual = _sum.valor ?? new Prisma.Decimal(0);
        if (somaAtual.gt(novoValorTotal)) {
          throw new AppError(
            409,
            "O valor total da tarefa não pode ser menor que a soma das partes cadastradas",
          );
        }
      }

      return tx.tarefa.update({ where: { id: idTarefa }, data: dadosUpdate });
    });
  },

  async gerarTarefasRecorrentes(agora = new Date()): Promise<{ criadas: number }> {
    const pendentes = await prisma.tarefa.findMany({
      where: {
        recorrencia: { in: [RecorrenciaTarefa.semanal, RecorrenciaTarefa.mensal] },
        proximaGeracaoEm: { lte: agora },
        statusAndamento: { not: StatusAndamento.CANCELADA },
        grupo: { encerradoEm: null },
        criador: { deletedAt: null },
      },
      orderBy: { proximaGeracaoEm: "asc" },
      take: 100,
      include: {
        partes: { select: { idUser: true, valor: true, descricao: true } },
        grupo: {
          select: {
            nome: true,
            membros: {
              select: {
                idUser: true,
                user: { select: { notificarDespesas: true, deletedAt: true } },
              },
            },
          },
        },
      },
    });

    let criadas = 0;
    for (const origem of pendentes) {
      const criou = await comTransacao(async (tx) => {
        const atual = await tx.tarefa.findUnique({
          where: { id: origem.id },
          select: {
            proximaGeracaoEm: true,
            recorrencia: true,
            statusAndamento: true,
          },
        });
        if (
          !atual?.proximaGeracaoEm ||
          atual.proximaGeracaoEm > agora ||
          atual.recorrencia === RecorrenciaTarefa.nenhuma ||
          atual.statusAndamento === StatusAndamento.CANCELADA
        ) {
          return false;
        }

        const duracaoMs = Math.max(
          origem.dataFinal.getTime() - origem.dataInicio.getTime(),
          3_600_000,
        );
        const novaDataFinal = avancarDataRecorrencia(
          origem.dataFinal,
          atual.recorrencia,
        );
        const novaDataInicio = new Date(novaDataFinal.getTime() - duracaoMs);
        const chaveRecorrencia = `${origem.id}:${novaDataFinal.toISOString()}`;

        const membrosAtivos = new Set(
          origem.grupo.membros
            .filter((m) => m.user.deletedAt === null)
            .map((m) => m.idUser),
        );
        const partesClonadas = origem.partes.filter((p) =>
          membrosAtivos.has(p.idUser),
        );

        let novaTarefa: {
          id: string;
          partes: { id: string; idUser: string; valor: Prisma.Decimal }[];
        };
        try {
          novaTarefa = await tx.tarefa.create({
            data: {
              idGrupo: origem.idGrupo,
              idUser: origem.idUser,
              nome: origem.nome,
              descricao: origem.descricao,
              valorTotal: origem.valorTotal,
              dataInicio: novaDataInicio,
              dataFinal: novaDataFinal,
              tipoTarefa: origem.tipoTarefa,
              statusAndamento: StatusAndamento.AGENDADA,
              recorrencia: atual.recorrencia,
              proximaGeracaoEm: novaDataFinal,
              chaveRecorrencia,
              ...(partesClonadas.length > 0
                ? {
                    partes: {
                      create: partesClonadas.map((p) => ({
                        idUser: p.idUser,
                        idGrupo: origem.idGrupo,
                        descricao: p.descricao,
                        valor: p.valor,
                      })),
                    },
                  }
                : {}),
            },
            include: { partes: { select: { id: true, idUser: true, valor: true } } },
          });
        } catch (erro) {
          if (erroPrismaComCodigo(erro, "P2002")) {
            await tx.tarefa.update({
              where: { id: origem.id },
              data: { proximaGeracaoEm: null },
            });
            return false;
          }
          throw erro;
        }

        await tx.tarefa.update({
          where: { id: origem.id },
          data: { proximaGeracaoEm: null },
        });

        const destinatarios = origem.grupo.membros.filter(
          (m) =>
            m.idUser !== origem.idUser &&
            m.user.deletedAt === null &&
            m.user.notificarDespesas,
        );
        if (destinatarios.length > 0) {
          await tx.notificacao.createMany({
            data: destinatarios.map(({ idUser: idDestinatario }) => ({
              idUser: idDestinatario,
              tipo: TipoNotificacao.TAREFA_CRIADA,
              titulo: "Nova tarefa recorrente no grupo",
              mensagem: `A tarefa recorrente "${origem.nome}" foi gerada no grupo "${origem.grupo.nome}".`,
              idGrupo: origem.idGrupo,
              idTarefa: novaTarefa.id,
              chaveEvento: `tarefa-criada:${novaTarefa.id}:${idDestinatario}`,
            })),
            skipDuplicates: true,
          });
        }

        if (novaTarefa.partes.length > 0) {
          await notificarCobrancasCriadas(tx, {
            idGrupo: origem.idGrupo,
            idTarefa: novaTarefa.id,
            nomeTarefa: origem.nome,
            partes: novaTarefa.partes,
          });
        }

        return true;
      });
      if (criou) criadas += 1;
    }

    return { criadas };
  },

  async excluir(idUser: string, idTarefa: string) {
    await comTransacao(async (tx) => {
      await exigirPermissaoEdicaoNaTransacao(tx, idUser, idTarefa);
      const partesComPagamento = await tx.parte.count({
        where: {
          idTarefa,
          status: {
            in: [StatusAndamento.EM_ANDAMENTO, StatusAndamento.FINALIZADA],
          },
        },
      });
      if (partesComPagamento > 0) {
        throw new AppError(
          409,
          "Não é possível excluir uma tarefa com pagamentos em andamento ou confirmados",
        );
      }
      await tx.tarefa.delete({ where: { id: idTarefa } });
    });
  },
};
