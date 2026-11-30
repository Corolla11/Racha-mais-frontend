import { randomUUID } from "node:crypto";
import { AppError } from "../../errors/AppError.js";
import { Funcao, TipoNotificacao } from "../../generated/prisma/enums.js";
import { exigirAcessoGrupo } from "../../lib/grupo-helpers.js";
import { comTransacao, erroPrismaComCodigo, prisma } from "../../lib/prisma.js";
import { exigirVagaMembroNoGrupo } from "../assinaturas/assinatura.service.js";

export const membroService = {
  async adicionar(idSolicitante: string, idGrupo: string, dados: { idUser?: string; email?: string }) {
    await exigirAcessoGrupo(idGrupo, { idUser: idSolicitante, dono: true });
    const usuario = dados.idUser
      ? await prisma.user.findUnique({ where: { id: dados.idUser }, select: { id: true, deletedAt: true } })
      : await prisma.user.findUnique({ where: { email: dados.email!.trim().toLowerCase() }, select: { id: true, deletedAt: true } });
    if (!usuario) throw new AppError(404, "Usuário não encontrado");
    if (usuario.deletedAt !== null) {
      throw new AppError(409, "Esta conta foi desativada");
    }

    return comTransacao(async (tx) => {
      const { grupo } = await exigirAcessoGrupo(idGrupo, {
        idUser: idSolicitante,
        dono: true,
        aberto: true,
        db: tx,
      });
      await exigirVagaMembroNoGrupo(tx, idGrupo);
      try {
        const membro = await tx.membro.create({
          data: { idUser: usuario.id, idGrupo, funcao: Funcao.membro },
          select: {
            idUser: true,
            idGrupo: true,
            funcao: true,
            user: { select: { id: true, name: true, image: true } },
          },
        });
        await tx.notificacao.createMany({
          data: [
            {
              idUser: usuario.id,
              tipo: TipoNotificacao.MEMBRO_ADICIONADO,
              titulo: "Você foi adicionado a um grupo",
              mensagem: `Você agora faz parte do grupo "${grupo.nome}".`,
              idGrupo,
              chaveEvento: `membro-adicionado:${idGrupo}:${usuario.id}:${randomUUID()}`,
            },
          ],
          skipDuplicates: true,
        });
        return membro;
      } catch (erro) {
        if (erroPrismaComCodigo(erro, "P2002")) {
          throw new AppError(409, "Este usuário já participa do grupo");
        }
        if (erroPrismaComCodigo(erro, "P2003")) {
          throw new AppError(404, "Usuário não encontrado");
        }
        throw erro;
      }
    });
  },

  async listar(idSolicitante: string, idGrupo: string) {
    await exigirAcessoGrupo(idGrupo, { idUser: idSolicitante });
    return prisma.membro.findMany({
      where: { idGrupo },
      orderBy: { user: { name: "asc" } },
      select: {
        idUser: true,
        idGrupo: true,
        funcao: true,
        user: { select: { id: true, name: true, image: true } },
      },
    });
  },

  async atualizarFuncao(
    idSolicitante: string,
    idGrupo: string,
    idUser: string,
    dados: { funcao: Funcao },
  ) {
    return comTransacao(async (tx) => {
      await exigirAcessoGrupo(idGrupo, {
        idUser: idSolicitante,
        dono: true,
        aberto: true,
        db: tx,
      });
      const membro = await tx.membro.findUnique({
        where: { idUser_idGrupo: { idUser, idGrupo } },
      });
      if (!membro) throw new AppError(404, "Membro não encontrado");

      const { funcao } = dados;
      if (membro.funcao === Funcao.dono && funcao !== Funcao.dono) {
        const quantidadeDonos = await tx.membro.count({
          where: { idGrupo, funcao: Funcao.dono, user: { deletedAt: null } },
        });
        if (quantidadeDonos <= 1) {
          throw new AppError(409, "O grupo precisa ter ao menos um dono");
        }
      }

      return tx.membro.update({
        where: { idUser_idGrupo: { idUser, idGrupo } },
        data: { funcao },
        select: {
          idUser: true,
          idGrupo: true,
          funcao: true,
          user: { select: { id: true, name: true, image: true } },
        },
      });
    });
  },

  async remover(idSolicitante: string, idGrupo: string, idUser: string) {
    await comTransacao(async (tx) => {
      const estaSaindo = idSolicitante === idUser;
      await exigirAcessoGrupo(idGrupo, {
        idUser: idSolicitante,
        dono: !estaSaindo,
        aberto: true,
        mensagemDono: "Apenas o dono pode remover outros membros",
        db: tx,
      });

      const membro = await tx.membro.findUnique({
        where: { idUser_idGrupo: { idUser, idGrupo } },
      });
      if (!membro) throw new AppError(404, "Membro não encontrado");

      if (membro.funcao === Funcao.dono) {
        const quantidadeDonos = await tx.membro.count({
          where: { idGrupo, funcao: Funcao.dono, user: { deletedAt: null } },
        });
        if (quantidadeDonos <= 1) {
          throw new AppError(409, "O grupo precisa ter ao menos um dono");
        }
      }

      const [partesCount, tarefasCount] = await Promise.all([
        tx.parte.count({ where: { idUser, tarefa: { idGrupo } } }),
        tx.tarefa.count({ where: { idUser, idGrupo } }),
      ]);
      if (partesCount > 0 || tarefasCount > 0) {
        throw new AppError(
          409,
          "Membros com tarefas ou cobranças vinculadas não podem ser removidos do grupo",
        );
      }

      await tx.membro.delete({
        where: { idUser_idGrupo: { idUser, idGrupo } },
      });
    });
  },
};
