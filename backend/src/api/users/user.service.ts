import { AppError } from "../../errors/AppError.js";
import { Funcao, StatusAssinaturaPro } from "../../generated/prisma/enums.js";
import { comTransacao, prisma } from "../../lib/prisma.js";
import { criarUrlLeituraAssinada, deletarObjetoS3 } from "../../lib/s3.js";

export type AtualizarPerfilDados = {
  name?: string;
  bio?: string;
  cidade?: string;
  telefone?: string;
  image?: string | null;
};

const usuarioPublico = {
  id: true,
  name: true,
  email: true,
  image: true,
  bio: true,
  cidade: true,
  telefone: true,
  notificarDespesas: true,
  createdAt: true,
  chavesPix: true,
};

export const userService = {
  async obterPerfil(idUser: string) {
    return prisma.user.findFirstOrThrow({
      where: { id: idUser, deletedAt: null },
      select: usuarioPublico,
    });
  },

  async atualizarPerfil(idUser: string, dados: AtualizarPerfilDados) {
    if (
      dados.image !== undefined &&
      dados.image !== null &&
      !dados.image.startsWith(`avatares/${idUser}/`)
    ) {
      throw new AppError(400, "Chave de avatar inválida");
    }
    const anterior =
      dados.image !== undefined
        ? (
            await prisma.user.findUnique({
              where: { id: idUser },
              select: { image: true },
            })
          )?.image
        : undefined;
    const atualizado = await prisma.user.update({
      where: { id: idUser },
      data: dados,
      select: usuarioPublico,
    });
    if (
      dados.image !== undefined &&
      anterior?.startsWith("avatares/") &&
      anterior !== dados.image
    ) {
      await deletarObjetoS3(anterior);
    }
    return atualizado;
  },

  async desativarConta(idUser: string) {
    await comTransacao(async (tx) => {
      const [assinaturaAtiva, grupoOrfao] = await Promise.all([
        tx.assinaturaPro.findFirst({
          where: {
            idUser,
            status: {
              in: [StatusAssinaturaPro.ATIVA, StatusAssinaturaPro.PENDENTE],
            },
          },
          select: { id: true },
        }),
        tx.grupo.findFirst({
          where: {
            encerradoEm: null,
            membros: {
              some: { idUser, funcao: Funcao.dono },
              none: {
                idUser: { not: idUser },
                funcao: Funcao.dono,
                user: { deletedAt: null },
              },
            },
          },
          select: { id: true },
        }),
      ]);
      if (assinaturaAtiva) {
        throw new AppError(
          409,
          "Cancele sua assinatura Pro antes de desativar a conta",
        );
      }
      if (grupoOrfao) {
        throw new AppError(
          409,
          "Transfira a propriedade ou encerre seus grupos ativos antes de desativar a conta",
        );
      }
      await tx.user.update({
        where: { id: idUser },
        data: { deletedAt: new Date() },
      });
      await tx.session.deleteMany({ where: { userId: idUser } });
    });
  },

  async obter(idUser: string, idAlvo: string) {
    return prisma.user.findFirstOrThrow({
      where: {
        id: idAlvo,
        deletedAt: null,
        OR: [
          { id: idUser },
          { membros: { some: { grupo: { membros: { some: { idUser } } } } } },
        ],
      },
      select: usuarioPublico,
    });
  },

  async obterAvatar(idUser: string, idAlvo: string) {
    const usuario = await prisma.user.findFirstOrThrow({
      where: {
        id: idAlvo,
        deletedAt: null,
        OR: [
          { id: idUser },
          { membros: { some: { grupo: { membros: { some: { idUser } } } } } },
        ],
      },
      select: { image: true },
    });
    if (!usuario.image?.startsWith("avatares/")) {
      throw new AppError(404, "Usuário não possui avatar");
    }
    return { url: await criarUrlLeituraAssinada({ key: usuario.image }) };
  },
};
