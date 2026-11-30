import { AppError, ForbiddenError } from "../../errors/AppError.js";
import { Prisma } from "../../generated/prisma/client.js";
import {
  Funcao,
  StatusAndamento,
  TipoNotificacao,
  type TipoTarefa,
} from "../../generated/prisma/enums.js";
import { exigirAcessoGrupo } from "../../lib/grupo-helpers.js";
import { comTransacao, prisma } from "../../lib/prisma.js";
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
  partes?: ParteSyncDados[];
};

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

      const tarefa = await tx.tarefa.create({
        data: {
          ...dadosTarefa,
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
          data: dadosTarefa,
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

      return tx.tarefa.update({ where: { id: idTarefa }, data: dadosTarefa });
    });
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
