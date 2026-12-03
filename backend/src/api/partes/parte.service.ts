import { AppError } from "../../errors/AppError.js";
import { Prisma } from "../../generated/prisma/client.js";
import { Funcao, StatusAndamento } from "../../generated/prisma/enums.js";
import { exigirAcessoGrupo } from "../../lib/grupo-helpers.js";
import { comTransacao, prisma } from "../../lib/prisma.js";
import { criarUrlLeituraAssinada, deletarObjetoS3 } from "../../lib/s3.js";
import { notificarCobrancasCriadas } from "../notificacoes/notificacao.service.js";

type DadosParte = {
  idUser?: string;
  descricao?: string;
  valor?: string;
  status?: StatusAndamento;
  comprovanteKey?: string | null;
  comprovanteNome?: string | null;
  motivoContestacao?: string | null;
};

type AlteracoesParte = {
  descricao?: string;
  valor?: string;
  status?: StatusAndamento;
  comprovanteKey?: string | null;
  comprovanteNome?: string | null;
  motivoContestacao?: string | null;
};

export function validarSomaPartes(
  somaAtual: Prisma.Decimal | null,
  valorNovo: string,
  valorTotal: Prisma.Decimal,
): void {
  const soma = somaAtual ?? new Prisma.Decimal(0);
  if (soma.plus(valorNovo).gt(valorTotal)) {
    throw new AppError(
      409,
      "A soma das partes não pode ultrapassar o valor total da tarefa",
    );
  }
}

async function exigirTarefa(idTarefa: string) {
  const tarefa = await prisma.tarefa.findUnique({
    where: { id: idTarefa },
    select: {
      id: true,
      idGrupo: true,
      idUser: true,
      nome: true,
      dataFinal: true,
      valorTotal: true,
    },
  });
  if (!tarefa) throw new AppError(404, "Tarefa não encontrada");
  return tarefa;
}

async function buscarMembro(idUser: string, idGrupo: string) {
  return prisma.membro.findUnique({
    where: { idUser_idGrupo: { idUser, idGrupo } },
    select: { idUser: true, idGrupo: true, funcao: true },
  });
}

async function exigirMembroDaTarefa(idUser: string, idTarefa: string) {
  const tarefa = await exigirTarefa(idTarefa);
  const membro = await buscarMembro(idUser, tarefa.idGrupo);
  if (!membro) throw new AppError(403, "Você não participa do grupo desta tarefa");
  return { tarefa, membro };
}

function podeGerenciar(
  idSolicitante: string,
  tarefa: { idUser: string },
  membro: { funcao: string } | null,
) {
  return (
    tarefa.idUser === idSolicitante || membro?.funcao === Funcao.dono
  );
}

const selecaoParte = {
  id: true,
  idUser: true,
  idTarefa: true,
  descricao: true,
  valor: true,
  status: true,
  comprovanteKey: true,
  comprovanteNome: true,
  motivoContestacao: true,
  user: { select: { id: true, name: true, image: true } },
};

export const parteService = {
  async criar(
    idSolicitante: string,
    idTarefa: string,
    dados: { idUser: string; valor: string; descricao?: string },
  ) {
    const idUser = dados.idUser;
    const descricao = dados.descricao ?? "";
    const valor = dados.valor;

    return comTransacao(async (tx) => {
      const tarefaAtual = await tx.tarefa.findUnique({
        where: { id: idTarefa },
        select: { id: true, idGrupo: true, idUser: true, nome: true, valorTotal: true },
      });
      if (!tarefaAtual) throw new AppError(404, "Tarefa não encontrada");

      const membro = await tx.membro.findUnique({
        where: { idUser_idGrupo: { idUser: idSolicitante, idGrupo: tarefaAtual.idGrupo } },
        select: { idUser: true, idGrupo: true, funcao: true },
      });
      if (!podeGerenciar(idSolicitante, tarefaAtual, membro)) {
        throw new AppError(
          403,
          "Apenas o criador da tarefa ou o dono do grupo pode criar partes",
        );
      }
      await exigirAcessoGrupo(tarefaAtual.idGrupo, { aberto: true, db: tx });

      const membroAtribuido = await tx.membro.findUnique({
        where: { idUser_idGrupo: { idUser, idGrupo: tarefaAtual.idGrupo } },
        select: { idUser: true },
      });
      if (!membroAtribuido) {
        throw new AppError(
          400,
          "O usuário atribuído deve ser membro do grupo da tarefa",
        );
      }

      const parteExistente = await tx.parte.findUnique({
        where: { idTarefa_idUser: { idTarefa, idUser } },
        select: { id: true },
      });
      if (parteExistente) {
        throw new AppError(
          409,
          "Este usuário já possui uma parte cadastrada nesta tarefa",
        );
      }

      const { _sum } = await tx.parte.aggregate({
        where: { idTarefa },
        _sum: { valor: true },
      });
      validarSomaPartes(_sum.valor, valor, tarefaAtual.valorTotal);

      const parte = await tx.parte.create({
        data: { idUser, idGrupo: tarefaAtual.idGrupo, idTarefa, descricao, valor },
        select: selecaoParte,
      });
      await notificarCobrancasCriadas(tx, {
        idGrupo: tarefaAtual.idGrupo,
        idTarefa,
        nomeTarefa: tarefaAtual.nome,
        partes: [{ id: parte.id, idUser: parte.idUser, valor: parte.valor }],
      });
      return parte;
    });
  },

  async listar(idSolicitante: string, idTarefa: string) {
    await exigirMembroDaTarefa(idSolicitante, idTarefa);
    return prisma.parte.findMany({
      where: { idTarefa },
      orderBy: { createdAt: "asc" },
      select: selecaoParte,
    });
  },

  async obter(idSolicitante: string, id: string) {
    const parte = await prisma.parte.findUnique({
      where: { id },
      select: { ...selecaoParte, tarefa: { select: { id: true, idGrupo: true } } },
    });
    if (!parte) throw new AppError(404, "Parte não encontrada");
    await exigirMembroDaTarefa(idSolicitante, parte.idTarefa);
    return parte;
  },

  async obterComprovante(idSolicitante: string, id: string) {
    const parte = await prisma.parte.findUnique({
      where: { id },
      select: {
        id: true,
        idTarefa: true,
        comprovanteKey: true,
        comprovanteNome: true,
      },
    });
    if (!parte) throw new AppError(404, "Parte não encontrada");
    await exigirMembroDaTarefa(idSolicitante, parte.idTarefa);
    if (!parte.comprovanteKey) {
      throw new AppError(404, "Esta parte não possui comprovante");
    }
    const url = await criarUrlLeituraAssinada({ key: parte.comprovanteKey });
    return { url, nome: parte.comprovanteNome };
  },

  async atualizar(idSolicitante: string, id: string, dados: DadosParte) {
    const alteracoes: AlteracoesParte = {};
    if (dados.descricao !== undefined) alteracoes.descricao = dados.descricao;
    if (dados.valor !== undefined) alteracoes.valor = dados.valor;
    if (dados.status !== undefined) alteracoes.status = dados.status;
    if (dados.comprovanteKey !== undefined) {
      if (
        dados.comprovanteKey !== null &&
        !dados.comprovanteKey.startsWith(`comprovantes/${id}/`)
      ) {
        throw new AppError(400, "Chave de comprovante inválida para esta parte");
      }
      alteracoes.comprovanteKey = dados.comprovanteKey;
    }
    if (dados.comprovanteNome !== undefined) {
      alteracoes.comprovanteNome = dados.comprovanteNome;
    }
    if (dados.motivoContestacao !== undefined) {
      alteracoes.motivoContestacao = dados.motivoContestacao;
    }

    const somenteAtualizacaoPropria = Object.keys(alteracoes).every(
      (k) =>
        k === "status" ||
        k === "comprovanteKey" ||
        k === "comprovanteNome" ||
        (k === "motivoContestacao" && alteracoes.motivoContestacao === null),
    );

    let comprovanteAnterior: string | null = null;
    const atualizada = await comTransacao(async (tx) => {
      const parteAtual = await tx.parte.findUnique({
        where: { id },
        select: {
          id: true,
          idUser: true,
          idTarefa: true,
          status: true,
          comprovanteKey: true,
          tarefa: { select: { id: true, idGrupo: true, idUser: true, valorTotal: true } },
        },
      });
      if (!parteAtual) throw new AppError(404, "Parte não encontrada");
      const tarefaAtual = parteAtual.tarefa;
      comprovanteAnterior = parteAtual.comprovanteKey ?? null;

      const membro = await tx.membro.findUnique({
        where: { idUser_idGrupo: { idUser: idSolicitante, idGrupo: tarefaAtual.idGrupo } },
        select: { idUser: true, idGrupo: true, funcao: true },
      });
      const podeGerenciarParte = podeGerenciar(idSolicitante, tarefaAtual, membro);

      if (!podeGerenciarParte && !membro) {
        throw new AppError(403, "Você não participa do grupo desta tarefa");
      }
      if (!podeGerenciarParte) {
        if (!(idSolicitante === parteAtual.idUser && somenteAtualizacaoPropria)) {
          throw new AppError(
            403,
            "Você só pode atualizar o status e o comprovante da sua própria parte",
          );
        }
        if (
          alteracoes.status !== undefined &&
          alteracoes.status !== StatusAndamento.EM_ANDAMENTO
        ) {
          throw new AppError(
            403,
            "Você só pode informar o pagamento da sua própria parte",
          );
        }
        if (
          parteAtual.status === StatusAndamento.FINALIZADA ||
          parteAtual.status === StatusAndamento.CANCELADA
        ) {
          throw new AppError(
            409,
            "Não é possível alterar uma cobrança já finalizada ou cancelada",
          );
        }
      } else if (
        alteracoes.status !== undefined &&
        alteracoes.status !== parteAtual.status &&
        (parteAtual.status === StatusAndamento.FINALIZADA ||
          parteAtual.status === StatusAndamento.CANCELADA)
      ) {
        throw new AppError(
          409,
          "Não é possível alterar o status de uma cobrança já finalizada ou cancelada",
        );
      }

      await exigirAcessoGrupo(tarefaAtual.idGrupo, { aberto: true, db: tx });

      if (alteracoes.valor !== undefined) {
        if (parteAtual.status !== StatusAndamento.AGENDADA) {
          throw new AppError(
            409,
            "Não é possível alterar o valor de uma parte que já está em andamento, finalizada ou cancelada",
          );
        }
        const { _sum } = await tx.parte.aggregate({
          where: { idTarefa: parteAtual.idTarefa, id: { not: id } },
          _sum: { valor: true },
        });
        validarSomaPartes(_sum.valor, alteracoes.valor, tarefaAtual.valorTotal);
      }

      return tx.parte.update({
        where: { id },
        data: alteracoes,
        select: selecaoParte,
      });
    });

    if (
      alteracoes.comprovanteKey !== undefined &&
      comprovanteAnterior !== null &&
      (comprovanteAnterior as string).startsWith("comprovantes/") &&
      comprovanteAnterior !== alteracoes.comprovanteKey
    ) {
      await deletarObjetoS3(comprovanteAnterior);
    }

    return atualizada;
  },

  async remover(idSolicitante: string, id: string) {
    let comprovanteRemovido: string | null = null;
    await comTransacao(async (tx) => {
      const parteAtual = await tx.parte.findUnique({
        where: { id },
        select: {
          id: true,
          status: true,
          comprovanteKey: true,
          tarefa: { select: { id: true, idGrupo: true, idUser: true } },
        },
      });
      if (!parteAtual) throw new AppError(404, "Parte não encontrada");
      const tarefaAtual = parteAtual.tarefa;
      comprovanteRemovido = parteAtual.comprovanteKey ?? null;

      const membro = await tx.membro.findUnique({
        where: { idUser_idGrupo: { idUser: idSolicitante, idGrupo: tarefaAtual.idGrupo } },
        select: { idUser: true, idGrupo: true, funcao: true },
      });
      if (!podeGerenciar(idSolicitante, tarefaAtual, membro)) {
        throw new AppError(
          403,
          "Apenas o criador da tarefa ou o dono do grupo pode remover partes",
        );
      }
      await exigirAcessoGrupo(tarefaAtual.idGrupo, { aberto: true, db: tx });
      if (parteAtual.status !== StatusAndamento.AGENDADA) {
        throw new AppError(
          409,
          "Não é possível remover uma parte que já está em andamento, finalizada ou cancelada",
        );
      }
      await tx.parte.delete({ where: { id } });
    });

    if (
      comprovanteRemovido !== null &&
      (comprovanteRemovido as string).startsWith("comprovantes/")
    ) {
      await deletarObjetoS3(comprovanteRemovido);
    }
  },
};
