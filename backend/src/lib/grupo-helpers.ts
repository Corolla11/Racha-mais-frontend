import { AppError } from "../errors/AppError.js";
import type { Prisma } from "../generated/prisma/client.js";
import { Funcao } from "../generated/prisma/enums.js";
import { prisma } from "./prisma.js";

type OpcoesAcessoGrupo = {
  idUser?: string;
  dono?: boolean;
  aberto?: boolean;
  mensagemDono?: string;
  db?: Pick<Prisma.TransactionClient, "grupo">;
};

export async function exigirAcessoGrupo(
  idGrupo: string,
  {
    idUser,
    dono = false,
    aberto = false,
    mensagemDono = "Apenas o dono do grupo pode fazer isso",
    db = prisma,
  }: OpcoesAcessoGrupo = {},
) {
  const grupo = (await db.grupo.findUnique({
    where: { id: idGrupo },
    select: {
      id: true,
      nome: true,
      encerradoEm: true,
      ...(idUser
        ? {
            membros: {
              where: { idUser },
              select: { idUser: true, idGrupo: true, funcao: true },
            },
          }
        : {}),
    },
  })) as {
    id: string;
    nome: string;
    encerradoEm: Date | null;
    membros?: { idUser: string; idGrupo: string; funcao: Funcao }[];
  } | null;

  if (!grupo) throw new AppError(404, "Grupo não encontrado");

  const membro = idUser ? (grupo.membros?.[0] ?? null) : null;
  if (idUser && !membro) {
    throw new AppError(403, "Você não participa deste grupo");
  }
  if (dono && membro?.funcao !== Funcao.dono) {
    throw new AppError(403, mensagemDono);
  }
  if (aberto && grupo.encerradoEm !== null) {
    throw new AppError(
      409,
      "Este grupo foi encerrado e está em modo somente leitura",
    );
  }

  return { grupo, membro };
}
