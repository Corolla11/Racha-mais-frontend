import { AppError } from "../../errors/AppError.js";
import { Funcao, RecorrenciaTarefa, StatusAndamento } from "../../generated/prisma/enums.js";
import { exigirAcessoGrupo } from "../../lib/grupo-helpers.js";
import { comTransacao, prisma } from "../../lib/prisma.js";
import { deletarObjetoS3 } from "../../lib/s3.js";
import {
  LIMITE_GRUPOS_GRATIS,
  LIMITE_GRUPOS_PRO,
  usuarioEhPro,
} from "../assinaturas/assinatura.service.js";
import type { CriarTarefaDados } from "../tarefas/tarefa.service.js";

const STATUS_PAGAMENTO_REGISTRADO = [
  StatusAndamento.EM_ANDAMENTO,
  StatusAndamento.FINALIZADA,
];

export const grupoService = {
  criar(
    idUser: string,
    dados: {
      nome: string;
      descricao?: string;
      tarefas?: Omit<CriarTarefaDados, "idGrupo" | "partes">[];
    },
  ) {
    const nome = dados.nome;
    const descricao = dados.descricao ?? "";
    const tarefas = dados.tarefas ?? [];

    return comTransacao(async (tx) => {
      const isPro = await usuarioEhPro(tx, idUser);
      const limite = isPro ? LIMITE_GRUPOS_PRO : LIMITE_GRUPOS_GRATIS;
      const gruposAtivos = await tx.grupo.count({
        where: {
          encerradoEm: null,
          membros: { some: { idUser, funcao: Funcao.dono } },
        },
      });
      if (gruposAtivos >= limite) {
        throw new AppError(
          409,
          isPro
            ? "Você atingiu o limite de 5 grupos ativos do plano Pro"
            : "Você atingiu o limite de 2 grupos ativos do plano Grátis. Assine o plano Pro para criar até 5 grupos",
        );
      }

      const grupo = await tx.grupo.create({
        data: {
          nome,
          descricao,
          membros: { create: { idUser, funcao: Funcao.dono } },
        },
      });

      if (tarefas.length > 0) {
        await tx.tarefa.createMany({
          data: tarefas.map((t) => {
            const recorrencia = t.recorrencia ?? RecorrenciaTarefa.nenhuma;
            return {
              idGrupo: grupo.id,
              idUser,
              nome: t.nome,
              descricao: t.descricao ?? "",
              valorTotal: t.valorTotal ?? 0,
              dataInicio: t.dataInicio,
              dataFinal: t.dataFinal,
              tipoTarefa: t.tipoTarefa,
              statusAndamento: t.statusAndamento ?? StatusAndamento.AGENDADA,
              recorrencia,
              proximaGeracaoEm:
                recorrencia === RecorrenciaTarefa.nenhuma ? null : t.dataFinal,
            };
          }),
        });
      }

      return grupo;
    });
  },

  listar(idUser: string) {
    return prisma.grupo.findMany({
      where: { membros: { some: { idUser } } },
      orderBy: { createdAt: "desc" },
    });
  },

  async obter(idUser: string, idGrupo: string) {
    await exigirAcessoGrupo(idGrupo, { idUser });
    return prisma.grupo.findUnique({
      where: { id: idGrupo },
      include: {
        membros: {
          include: { user: { select: { id: true, name: true, image: true } } },
        },
      },
    });
  },

  async atualizar(
    idUser: string,
    idGrupo: string,
    dados: { nome?: string; descricao?: string },
  ) {
    return comTransacao(async (tx) => {
      await exigirAcessoGrupo(idGrupo, { idUser, dono: true, aberto: true, db: tx });
      return tx.grupo.update({ where: { id: idGrupo }, data: dados });
    });
  },

  async encerrar(idUser: string, idGrupo: string) {
    let comprovantesParaLimpar: string[] = [];
    const resultado = await comTransacao(async (tx) => {
      await exigirAcessoGrupo(idGrupo, { idUser, dono: true, db: tx });
      const atual = await tx.grupo.findUniqueOrThrow({
        where: { id: idGrupo },
      });
      if (atual.encerradoEm !== null) return { ...atual, excluido: false };

      const partesComPagamento = await tx.parte.count({
        where: {
          tarefa: { idGrupo },
          status: { in: STATUS_PAGAMENTO_REGISTRADO },
        },
      });
      if (partesComPagamento === 0) {
        const partesComComprovante = await tx.parte.findMany({
          where: { tarefa: { idGrupo }, comprovanteKey: { not: null } },
          select: { comprovanteKey: true },
        });
        comprovantesParaLimpar = partesComComprovante
          .map((p) => p.comprovanteKey)
          .filter((k): k is string => Boolean(k?.startsWith("comprovantes/")));
        await tx.grupo.delete({ where: { id: idGrupo } });
        return { id: idGrupo, excluido: true };
      }

      const [tarefasAbertas, partesPendentes] = await Promise.all([
        tx.tarefa.count({
          where: {
            idGrupo,
            statusAndamento: {
              notIn: [StatusAndamento.FINALIZADA, StatusAndamento.CANCELADA],
            },
          },
        }),
        tx.parte.count({
          where: {
            tarefa: { idGrupo },
            status: {
              notIn: [StatusAndamento.FINALIZADA, StatusAndamento.CANCELADA],
            },
          },
        }),
      ]);
      if (tarefasAbertas > 0 || partesPendentes > 0) {
        throw new AppError(
          409,
          "Conclua todas as tarefas e confirme todos os pagamentos pendentes antes de encerrar o grupo",
        );
      }
      const atualizado = await tx.grupo.update({
        where: { id: idGrupo },
        data: { encerradoEm: new Date() },
      });
      return { ...atualizado, excluido: false };
    });

    for (const key of comprovantesParaLimpar) {
      await deletarObjetoS3(key);
    }
    return resultado;
  },

  async excluir(idUser: string, idGrupo: string) {
    let comprovantesParaLimpar: string[] = [];
    await comTransacao(async (tx) => {
      await exigirAcessoGrupo(idGrupo, { idUser, dono: true, db: tx });
      const partesComPagamento = await tx.parte.count({
        where: {
          tarefa: { idGrupo },
          status: { in: STATUS_PAGAMENTO_REGISTRADO },
        },
      });
      if (partesComPagamento > 0) {
        throw new AppError(
          409,
          "Grupos com pagamentos informados ou confirmados não podem ser excluídos; encerre o grupo para manter o histórico",
        );
      }
      const partesComComprovante = await tx.parte.findMany({
        where: { tarefa: { idGrupo }, comprovanteKey: { not: null } },
        select: { comprovanteKey: true },
      });
      comprovantesParaLimpar = partesComComprovante
        .map((p) => p.comprovanteKey)
        .filter((k): k is string => Boolean(k?.startsWith("comprovantes/")));
      await tx.grupo.delete({ where: { id: idGrupo } });
    });

    for (const key of comprovantesParaLimpar) {
      await deletarObjetoS3(key);
    }
  },
};
