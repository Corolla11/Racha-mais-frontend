import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { AppError } from "../errors/AppError.js";
import { Prisma, PrismaClient } from "../generated/prisma/client.js";

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error("DATABASE_URL is not set");
}

const adapter = new PrismaPg({
  connectionString: databaseUrl,
});

export const prisma = new PrismaClient({
  adapter,
});

const MAX_TENTATIVAS_TRANSACAO = 3;

export function erroPrismaComCodigo(erro: unknown, codigo: string): boolean {
  return (
    erro instanceof Prisma.PrismaClientKnownRequestError && erro.code === codigo
  );
}

export async function comRetryDeConflito<T>(
  operacao: () => Promise<T>,
  mensagemConflito = "O recurso foi alterado por outra operação. Tente novamente",
): Promise<T> {
  for (let tentativa = 1; tentativa <= MAX_TENTATIVAS_TRANSACAO; tentativa += 1) {
    try {
      return await operacao();
    } catch (erro) {
      if (!erroPrismaComCodigo(erro, "P2034")) throw erro;
      if (tentativa === MAX_TENTATIVAS_TRANSACAO) {
        throw new AppError(409, mensagemConflito);
      }
    }
  }
  throw new AppError(409, "Não foi possível concluir a operação concorrente");
}

export function comTransacao<T>(
  operacao: (tx: Prisma.TransactionClient) => Promise<T>,
  mensagemConflito = "O recurso foi alterado por outra operação. Tente novamente",
): Promise<T> {
  return comRetryDeConflito(
    () => prisma.$transaction(operacao, { isolationLevel: "Serializable" }),
    mensagemConflito,
  );
}
