import { AppError } from "../../errors/AppError.js";
import { Funcao, StatusAndamento } from "../../generated/prisma/enums.js";
import { exigirAcessoGrupo } from "../../lib/grupo-helpers.js";
import { comTransacao, prisma } from "../../lib/prisma.js";
import {
  LIMITE_GRUPOS_GRATIS,
  LIMITE_GRUPOS_PRO,
  usuarioEhPro,
} from "../assinaturas/assinatura.service.js";

export const grupoService = {
  criar(idUser: string, dados: { nome: string; descricao?: string }) {
    const nome = dados.nome;
    const descricao = dados.descricao ?? "";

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

      return tx.grupo.create({
        data: {
          nome,
          descricao,
          membros: { create: { idUser, funcao: Funcao.dono } },
        },
      });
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
    return comTransacao(async (tx) => {
      await exigirAcessoGrupo(idGrupo, { idUser, dono: true, db: tx });
      const atual = await tx.grupo.findUniqueOrThrow({
        where: { id: idGrupo },
      });
      if (atual.encerradoEm !== null) return atual;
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
      return tx.grupo.update({
        where: { id: idGrupo },
        data: { encerradoEm: new Date() },
      });
    });
  },

  async excluir(idUser: string, idGrupo: string) {
    await comTransacao(async (tx) => {
      await exigirAcessoGrupo(idGrupo, { idUser, dono: true, db: tx });
      const [partesCount, tarefasComValorCount] = await Promise.all([
        tx.parte.count({ where: { tarefa: { idGrupo } } }),
        tx.tarefa.count({ where: { idGrupo, valorTotal: { gt: 0 } } }),
      ]);
      if (partesCount > 0 || tarefasComValorCount > 0) {
        throw new AppError(
          409,
          "Grupos com cobranças ou pagamentos não podem ser excluídos; encerre o grupo para manter o histórico",
        );
      }
      await tx.grupo.delete({ where: { id: idGrupo } });
    });
  },
};
