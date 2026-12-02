import { AppError } from "../../errors/AppError.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { TipoNotificacao } from "../../generated/prisma/enums.js";
import { prisma } from "../../lib/prisma.js";

const HORAS_AVISO_PRAZO = 24;
const HORAS_JANELA_ATRASO = 24;
const LOCK_ID_LEMBRETES = 84209173;
const LOTE_LEMBRETES = 500;

export async function notificarCobrancasCriadas(
  tx: Pick<Prisma.TransactionClient, "user" | "notificacao">,
  params: {
    idGrupo: string;
    idTarefa: string;
    nomeTarefa: string;
    partes: { id: string; idUser: string; valor: Prisma.Decimal | string | number }[];
  },
) {
  if (params.partes.length === 0) return;
  const userIds = [...new Set(params.partes.map((p) => p.idUser))];
  const destinatarios = await tx.user.findMany({
    where: { id: { in: userIds }, notificarDespesas: true },
    select: { id: true },
  });
  const habilitados = new Set(destinatarios.map((u) => u.id));
  const dados = params.partes
    .filter((p) => habilitados.has(p.idUser))
    .map((p) => ({
      idUser: p.idUser,
      tipo: TipoNotificacao.COBRANCA_CRIADA,
      titulo: "Nova cobrança",
      mensagem: `Você recebeu uma cobrança de ${Number(p.valor).toLocaleString("pt-BR", { style: "currency", currency: "BRL" })} na tarefa "${params.nomeTarefa}".`,
      idGrupo: params.idGrupo,
      idTarefa: params.idTarefa,
      idParte: p.id,
      chaveEvento: `cobranca-criada:${p.id}`,
    }));
  if (dados.length > 0) {
    await tx.notificacao.createMany({ data: dados, skipDuplicates: true });
  }
}

export type NovaNotificacao = {
  idUser: string;
  tipo: TipoNotificacao;
  titulo: string;
  mensagem: string;
  chaveEvento: string;
  idGrupo?: string | null;
  idTarefa?: string | null;
  idParte?: string | null;
};

type ParteComPrazo = {
  id: string;
  idUser: string;
  idTarefa: string;
  tarefa: { idGrupo: string; nome: string; dataFinal: Date };
};

const selecaoPublica = {
  id: true,
  tipo: true,
  titulo: true,
  mensagem: true,
  idGrupo: true,
  idTarefa: true,
  idParte: true,
  lidaEm: true,
  createdAt: true,
};

export function construirLembretesDePrazo(
  partes: ParteComPrazo[],
  agora: Date,
): NovaNotificacao[] {
  return partes.map((parte) => {
    const dataFinal = parte.tarefa.dataFinal;
    const proximoDoPrazo = dataFinal > agora;
    const tipo = proximoDoPrazo
      ? TipoNotificacao.PRAZO_PROXIMO
      : TipoNotificacao.PRAZO_VENCIDO;

    return {
      idUser: parte.idUser,
      tipo,
      titulo: proximoDoPrazo ? "Prazo se aproximando" : "Prazo vencido",
      mensagem: proximoDoPrazo
        ? `A tarefa "${parte.tarefa.nome}" vence nas próximas 24 horas.`
        : `O prazo da tarefa "${parte.tarefa.nome}" venceu.`,
      idGrupo: parte.tarefa.idGrupo,
      idTarefa: parte.idTarefa,
      idParte: parte.id,
      chaveEvento: `prazo:${tipo}:${parte.id}:${dataFinal.toISOString()}`,
    };
  });
}

export const notificacaoService = {
  async listar(
    idUser: string,
    options: { naoLidas: boolean; pagina: number; limite: number },
  ) {
    const where = {
      idUser,
      ...(options.naoLidas ? { lidaEm: null } : {}),
    };
    const [notificacoes, naoLidas] = await prisma.$transaction([
      prisma.notificacao.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (options.pagina - 1) * options.limite,
        take: options.limite + 1,
        select: selecaoPublica,
      }),
      prisma.notificacao.count({ where: { idUser, lidaEm: null } }),
    ]);
    const temMais = notificacoes.length > options.limite;
    return {
      notificacoes: notificacoes.slice(0, options.limite),
      naoLidas,
      pagina: options.pagina,
      limite: options.limite,
      temMais,
    };
  },

  async marcarLida(idUser: string, id: string) {
    const resultado = await prisma.notificacao.updateMany({
      where: { id, idUser, lidaEm: null },
      data: { lidaEm: new Date() },
    });
    if (resultado.count === 0) {
      const notificacao = await prisma.notificacao.findFirst({
        where: { id, idUser },
        select: { id: true },
      });
      if (!notificacao) throw new AppError(404, "Notificação não encontrada");
    }
  },

  marcarTodasLidas(idUser: string) {
    return prisma.notificacao.updateMany({
      where: { idUser, lidaEm: null },
      data: { lidaEm: new Date() },
    });
  },

  salvarPreferencias(idUser: string, notificarDespesas: boolean) {
    return prisma.user.update({
      where: { id: idUser },
      data: { notificarDespesas },
      select: { notificarDespesas: true },
    });
  },

  async emitirLembretesDePrazo(agora = new Date()) {
    return prisma.$transaction(async (tx) => {
      const [{ locked }] = await tx.$queryRaw<{ locked: boolean }[]>`
        SELECT pg_try_advisory_xact_lock(${LOCK_ID_LEMBRETES}) AS locked
      `;
      if (!locked) return { count: 0 };

      const fimProximoPrazo = new Date(
        agora.getTime() + HORAS_AVISO_PRAZO * 60 * 60 * 1000,
      );
      const inicioAtrasoRecente = new Date(
        agora.getTime() - HORAS_JANELA_ATRASO * 60 * 60 * 1000,
      );
      let cursorId: string | undefined;
      let totalCriadas = 0;

      while (true) {
        const partes = await tx.parte.findMany({
          where: {
            status: { notIn: ["FINALIZADA", "CANCELADA"] },
            user: { notificarDespesas: true, deletedAt: null },
            tarefa: {
              dataFinal: { gt: inicioAtrasoRecente, lte: fimProximoPrazo },
              statusAndamento: { notIn: ["FINALIZADA", "CANCELADA"] },
              grupo: { encerradoEm: null },
            },
          },
          orderBy: { id: "asc" },
          take: LOTE_LEMBRETES,
          ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
          select: {
            id: true,
            idUser: true,
            idTarefa: true,
            tarefa: { select: { idGrupo: true, nome: true, dataFinal: true } },
          },
        });

        if (partes.length === 0) break;

        const notificacoes = construirLembretesDePrazo(partes, agora);
        const { count } = await tx.notificacao.createMany({
          data: notificacoes,
          skipDuplicates: true,
        });
        totalCriadas += count;

        if (partes.length < LOTE_LEMBRETES) break;
        cursorId = partes[partes.length - 1].id;
      }

      return { count: totalCriadas };
    });
  },
};

export function iniciarAgendadorDeNotificacoes(
  intervaloMs = 15 * 60 * 1000,
  antesDeExecutar?: () => Promise<unknown>,
): () => void {
  let executando = false;
  const executar = async () => {
    if (executando) return;
    executando = true;
    try {
      if (antesDeExecutar) await antesDeExecutar();
      const resultado = await notificacaoService.emitirLembretesDePrazo();
      if (resultado.count > 0) {
        console.info(`Lembretes de prazo criados: ${resultado.count}`);
      }
    } catch (erro) {
      console.error("Falha ao processar lembretes de prazo", erro);
    } finally {
      executando = false;
    }
  };

  void executar();
  const timer = setInterval(() => void executar(), intervaloMs);
  timer.unref();
  return () => clearInterval(timer);
}
