import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { Prisma } from "../../generated/prisma/client.js";
import {
  CicloPlano,
  Funcao,
  StatusAssinaturaPro,
} from "../../generated/prisma/enums.js";
import { AppError } from "../../errors/AppError.js";
import { postAbacatePay } from "../../lib/abacatePay.js";
import { comTransacao, prisma } from "../../lib/prisma.js";

export const LIMITE_GRUPOS_GRATIS = 2;
export const LIMITE_GRUPOS_PRO = 5;
export const LIMITE_MEMBROS_GRATIS = 10;
export const LIMITE_MEMBROS_PRO = 15;

export async function usuarioEhPro(
  db: Pick<Prisma.TransactionClient, "assinaturaPro">,
  idUser: string,
): Promise<boolean> {
  const assinatura = await db.assinaturaPro.findUnique({
    where: { idUser },
    select: { status: true },
  });
  return assinatura?.status === StatusAssinaturaPro.ATIVA;
}

export async function grupoTemDonoPro(
  db: Pick<Prisma.TransactionClient, "membro">,
  idGrupo: string,
): Promise<boolean> {
  const donosPro = await db.membro.count({
    where: {
      idGrupo,
      funcao: Funcao.dono,
      user: { assinaturaPro: { status: StatusAssinaturaPro.ATIVA } },
    },
  });
  return donosPro > 0;
}

export async function exigirVagaMembroNoGrupo(
  db: Pick<Prisma.TransactionClient, "membro">,
  idGrupo: string,
): Promise<void> {
  const totalMembros = await db.membro.count({ where: { idGrupo } });
  const temDonoPro = await grupoTemDonoPro(db, idGrupo);
  const limite = temDonoPro ? LIMITE_MEMBROS_PRO : LIMITE_MEMBROS_GRATIS;
  if (totalMembros >= limite) {
    throw new AppError(
      409,
      temDonoPro
        ? "Este grupo atingiu o limite de 15 membros do plano Pro"
        : "Este grupo atingiu o limite de 10 membros do plano Grátis. Um dono com plano Pro amplia o limite para até 15 membros",
    );
  }
}

const VALOR_MENSAL_CENTAVOS = 490;
const VALOR_ANUAL_CENTAVOS = 4990;

const checkoutSchema = z.object({
  id: z.string(),
  url: z.string().url(),
  amount: z.number().int().nonnegative(),
});

const assinaturaCanceladaSchema = z.object({
  id: z.string(),
  status: z.literal("CANCELLED"),
});

const checkoutExcluidoSchema = z.object({
  id: z.string(),
});

const webhookSchema = z.object({
  id: z.string().min(1),
  event: z.string().min(1),
  data: z.object({
    subscription: z
      .object({
        id: z.string().optional(),
        checkoutId: z.string().nullable().optional(),
        externalId: z.string().nullable().optional(),
      })
      .optional(),
  }),
});

type Ciclo = "mensal" | "anual";

function definirCiclo(ciclo: Ciclo): CicloPlano {
  return ciclo === "mensal" ? CicloPlano.mensal : CicloPlano.anual;
}

function valorDoCiclo(ciclo: Ciclo): number {
  return ciclo === "mensal"
    ? VALOR_MENSAL_CENTAVOS
    : VALOR_ANUAL_CENTAVOS;
}

function produtoDoCiclo(ciclo: Ciclo): string {
  const id =
    ciclo === "mensal"
      ? process.env.ABACATEPAY_PRO_MONTHLY_PRODUCT_ID
      : process.env.ABACATEPAY_PRO_ANNUAL_PRODUCT_ID;
  if (!id?.trim()) {
    throw new AppError(
      503,
      `O produto Pro ${ciclo} não está configurado na AbacatePay`,
    );
  }
  return id.trim();
}

function urlDeCheckout(
  nome: "ABACATEPAY_RETURN_URL" | "ABACATEPAY_COMPLETION_URL",
) {
  const url = process.env[nome]?.trim();
  if (!url) throw new AppError(503, `${nome} não está configurada`);
  if (!z.string().url().safeParse(url).success) {
    throw new AppError(503, `${nome} deve ser uma URL válida`);
  }
  return url;
}

function iguaisEmTempoConstante(a: string, b: string): boolean {
  const bufferA = Buffer.from(a);
  const bufferB = Buffer.from(b);
  return bufferA.length === bufferB.length && timingSafeEqual(bufferA, bufferB);
}

export function verificarAssinaturaWebhook(
  corpo: Buffer,
  assinatura: string | undefined,
): boolean {
  const chave = process.env.ABACATEPAY_WEBHOOK_PUBLIC_KEY?.trim();
  if (!chave || !assinatura) return false;

  const esperada = createHmac("sha256", chave).update(corpo).digest("base64");
  return iguaisEmTempoConstante(esperada, assinatura);
}

export function verificarSecretWebhook(secret: string | undefined): boolean {
  const esperado = process.env.ABACATEPAY_WEBHOOK_SECRET?.trim();
  return Boolean(esperado && secret && iguaisEmTempoConstante(esperado, secret));
}

const BENEFICIOS_PRO = [
  "Até 5 grupos ativos simultâneos (+3 grupos)",
  "Até 15 membros por grupo (+5 membros)",
  "Benefícios aplicados a todos os grupos em que você é dono",
];

export const assinaturaService = {
  listarPlanos() {
    return [
      {
        id: "pro-mensal",
        nome: "Pro",
        ciclo: "mensal",
        valorCentavos: VALOR_MENSAL_CENTAVOS,
        moeda: "BRL",
        beneficios: BENEFICIOS_PRO,
      },
      {
        id: "pro-anual",
        nome: "Pro",
        ciclo: "anual",
        valorCentavos: VALOR_ANUAL_CENTAVOS,
        moeda: "BRL",
        beneficios: BENEFICIOS_PRO,
      },
    ];
  },

  async obterDoUsuario(idUser: string) {
    const assinatura = await prisma.assinaturaPro.findUnique({
      where: { idUser },
      select: {
        ciclo: true,
        status: true,
        valorCentavos: true,
        checkoutUrl: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    const isPro = assinatura?.status === StatusAssinaturaPro.ATIVA;

    return {
      isPro,
      limites: {
        maxGruposAtivos: isPro ? LIMITE_GRUPOS_PRO : LIMITE_GRUPOS_GRATIS,
        maxMembrosPorGrupo: isPro ? LIMITE_MEMBROS_PRO : LIMITE_MEMBROS_GRATIS,
      },
      assinatura: assinatura ?? null,
    };
  },

  async criarCheckout(idUser: string, ciclo: Ciclo) {
    const productId = produtoDoCiclo(ciclo);
    const returnUrl = urlDeCheckout("ABACATEPAY_RETURN_URL");
    const completionUrl = urlDeCheckout("ABACATEPAY_COMPLETION_URL");

    const reserva = await comTransacao(async (tx) => {
      const existente = await tx.assinaturaPro.findUnique({
        where: { idUser },
      });

      if (existente?.status === StatusAssinaturaPro.ATIVA) {
        throw new AppError(409, "Você já possui uma assinatura Pro ativa");
      }
      if (existente?.status === StatusAssinaturaPro.PENDENTE) {
        if (existente.ciclo === definirCiclo(ciclo) && existente.checkoutUrl) {
          return {
            reaproveitado: true as const,
            resposta: {
              checkoutUrl: existente.checkoutUrl,
              status: existente.status,
              ciclo: existente.ciclo,
              valorCentavos: existente.valorCentavos,
              moeda: "BRL",
            },
          };
        }
        throw new AppError(
          409,
          "Já existe um checkout Pro pendente para sua conta",
        );
      }

      const assinatura = existente
        ? await tx.assinaturaPro.update({
            where: { idUser },
            data: {
              ciclo: definirCiclo(ciclo),
              status: StatusAssinaturaPro.PENDENTE,
              valorCentavos: valorDoCiclo(ciclo),
              providerCheckoutId: null,
              providerSubscriptionId: null,
              checkoutUrl: null,
            },
          })
        : await tx.assinaturaPro.create({
            data: {
              idUser,
              ciclo: definirCiclo(ciclo),
              status: StatusAssinaturaPro.PENDENTE,
              valorCentavos: valorDoCiclo(ciclo),
            },
          });

      return { reaproveitado: false as const, assinatura };
    });

    if (reserva.reaproveitado) return reserva.resposta;
    const { assinatura } = reserva;

    try {
      const checkout = await postAbacatePay(
        "/subscriptions/create",
        {
          items: [{ id: productId, quantity: 1 }],
          externalId: assinatura.id,
          returnUrl,
          completionUrl,
          methods: ["CARD"],
        },
        checkoutSchema,
      );

      if (checkout.amount !== valorDoCiclo(ciclo)) {
        await postAbacatePay(
          `/subscriptions/checkouts/delete?id=${encodeURIComponent(checkout.id)}`,
          {},
          checkoutExcluidoSchema,
        );
        throw new AppError(
          409,
          "O preço do produto Pro na AbacatePay não corresponde ao preço configurado no app",
        );
      }

      const atualizada = await comTransacao(async (tx) => {
        const resultado = await tx.assinaturaPro.updateMany({
          where: { idUser, status: StatusAssinaturaPro.PENDENTE },
          data: {
            providerCheckoutId: checkout.id,
            checkoutUrl: checkout.url,
          },
        });
        const atual = await tx.assinaturaPro.findUnique({
          where: { idUser },
          select: {
            status: true,
            ciclo: true,
            valorCentavos: true,
            checkoutUrl: true,
          },
        });
        if (!atual) {
          throw new AppError(409, "Assinatura não encontrada após criar checkout");
        }
        if (resultado.count === 0 && atual.status !== StatusAssinaturaPro.ATIVA) {
          throw new AppError(
            409,
            "O status da assinatura mudou durante a criação do checkout",
          );
        }
        return atual;
      });

      return {
        checkoutUrl: atualizada.checkoutUrl ?? checkout.url,
        status: atualizada.status,
        ciclo: atualizada.ciclo,
        valorCentavos: atualizada.valorCentavos,
        moeda: "BRL",
      };
    } catch (error) {
      await prisma.assinaturaPro.updateMany({
        where: { idUser, status: StatusAssinaturaPro.PENDENTE },
        data: { status: StatusAssinaturaPro.FALHOU },
      });
      throw error;
    }
  },

  async cancelarDoUsuario(idUser: string) {
    const acao = await comTransacao(async (tx) => {
      const assinatura = await tx.assinaturaPro.findUnique({
        where: { idUser },
      });
      if (!assinatura) {
        throw new AppError(409, "Não há assinatura Pro ativa para cancelar");
      }
      if (assinatura.status === StatusAssinaturaPro.CANCELADA) {
        return { jaCancelada: true as const };
      }
      if (assinatura.status === StatusAssinaturaPro.PENDENTE) {
        if (!assinatura.providerCheckoutId) {
          throw new AppError(
            409,
            "O checkout Pro ainda está sendo processado. Tente novamente em instantes",
          );
        }
        return {
          jaCancelada: false as const,
          tipo: "checkout" as const,
          providerId: assinatura.providerCheckoutId,
        };
      }
      if (
        assinatura.status === StatusAssinaturaPro.ATIVA &&
        assinatura.providerSubscriptionId
      ) {
        return {
          jaCancelada: false as const,
          tipo: "subscription" as const,
          providerId: assinatura.providerSubscriptionId,
        };
      }
      throw new AppError(409, "Não há assinatura Pro ativa para cancelar");
    });

    if (acao.jaCancelada) {
      return { status: StatusAssinaturaPro.CANCELADA };
    }

    if (acao.tipo === "checkout" && acao.providerId) {
      await postAbacatePay(
        `/subscriptions/checkouts/delete?id=${encodeURIComponent(acao.providerId)}`,
        {},
        checkoutExcluidoSchema,
      );
    } else if (acao.tipo === "subscription") {
      await postAbacatePay(
        "/subscriptions/cancel",
        { id: acao.providerId },
        assinaturaCanceladaSchema,
      );
    }

    return comTransacao(async (tx) => {
      const where =
        acao.tipo === "checkout"
          ? {
              idUser,
              status: StatusAssinaturaPro.PENDENTE,
              providerCheckoutId: acao.providerId,
            }
          : {
              idUser,
              status: StatusAssinaturaPro.ATIVA,
              providerSubscriptionId: acao.providerId,
            };
      const atualizado = await tx.assinaturaPro.updateMany({
        where,
        data: { status: StatusAssinaturaPro.CANCELADA },
      });
      if (atualizado.count === 0) {
        const atual = await tx.assinaturaPro.findUnique({
          where: { idUser },
          select: { status: true },
        });
        if (atual?.status === StatusAssinaturaPro.CANCELADA) {
          return { status: StatusAssinaturaPro.CANCELADA };
        }
        throw new AppError(
          409,
          "O status da assinatura mudou durante o cancelamento. Atualize a página e tente novamente",
        );
      }
      return { status: StatusAssinaturaPro.CANCELADA };
    });
  },

  async processarWebhook(corpo: unknown) {
    const evento = webhookSchema.parse(corpo);
    const assinatura = evento.data.subscription;

    await prisma.$transaction(async (tx) => {
      const insercaoEvento = await tx.eventoAbacatePay.createMany({
        data: { id: evento.id, evento: evento.event },
        skipDuplicates: true,
      });
      if (insercaoEvento.count === 0) return;

      if (evento.event === "subscription.completed") {
        if (!assinatura?.id || !assinatura.checkoutId) {
          throw new AppError(400, "Evento de assinatura sem IDs obrigatórios");
        }
        let resultado = await tx.assinaturaPro.updateMany({
          where: {
            providerCheckoutId: assinatura.checkoutId,
            status: StatusAssinaturaPro.PENDENTE,
          },
          data: {
            providerSubscriptionId: assinatura.id,
            status: StatusAssinaturaPro.ATIVA,
          },
        });
        if (resultado.count === 0 && assinatura.externalId) {
          resultado = await tx.assinaturaPro.updateMany({
            where: {
              id: assinatura.externalId,
              status: StatusAssinaturaPro.PENDENTE,
            },
            data: {
              providerCheckoutId: assinatura.checkoutId,
              providerSubscriptionId: assinatura.id,
              status: StatusAssinaturaPro.ATIVA,
            },
          });
        }
        if (resultado.count === 0) {
          throw new AppError(
            409,
            "Assinatura pendente ainda não encontrada para este checkout",
          );
        }
      } else if (evento.event === "subscription.cancelled") {
        if (!assinatura?.id) {
          throw new AppError(400, "Evento de cancelamento sem ID de assinatura");
        }
        await tx.assinaturaPro.updateMany({
          where: { providerSubscriptionId: assinatura.id },
          data: { status: StatusAssinaturaPro.CANCELADA },
        });
      } else if (evento.event === "subscription.renewed") {
        if (!assinatura?.id) {
          throw new AppError(400, "Evento de renovação sem ID de assinatura");
        }
        await tx.assinaturaPro.updateMany({
          where: {
            providerSubscriptionId: assinatura.id,
            status: StatusAssinaturaPro.ATIVA,
          },
          data: { updatedAt: new Date() },
        });
      }
    });
  },
};
