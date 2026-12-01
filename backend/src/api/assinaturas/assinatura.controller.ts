import type { Request, Response } from "express";
import { z } from "zod";
import { AppError } from "../../errors/AppError.js";
import {
  assinaturaService,
  verificarAssinaturaWebhook,
  verificarSecretWebhook,
} from "./assinatura.service.js";

const criarCheckoutSchema = z
  .object({
    ciclo: z.enum(["mensal", "anual"], "Ciclo deve ser mensal ou anual"),
  })
  .strict();

export const assinaturaController = {
  listarPlanos(_req: Request, res: Response) {
    res.json({ planos: assinaturaService.listarPlanos() });
  },

  async obterDoUsuario(_req: Request, res: Response) {
    res.json(await assinaturaService.obterDoUsuario(res.locals.user.id));
  },

  async criarCheckout(req: Request, res: Response) {
    const { ciclo } = criarCheckoutSchema.parse(req.body);
    res.status(201).json(
      await assinaturaService.criarCheckout(res.locals.user.id, ciclo),
    );
  },

  async cancelarDoUsuario(_req: Request, res: Response) {
    res.json(await assinaturaService.cancelarDoUsuario(res.locals.user.id));
  },

  async receberWebhook(req: Request, res: Response) {
    if (!Buffer.isBuffer(req.body)) {
      throw new AppError(400, "Corpo do webhook inválido");
    }
    const secret =
      typeof req.query.webhookSecret === "string"
        ? req.query.webhookSecret
        : req.get("X-Webhook-Secret");
    if (!verificarSecretWebhook(secret)) {
      return res.status(401).json({ error: "Webhook não autorizado" });
    }
    if (
      !verificarAssinaturaWebhook(
        req.body,
        req.get("X-Webhook-Signature"),
      )
    ) {
      return res.status(401).json({ error: "Assinatura do webhook inválida" });
    }

    let payload: unknown;
    try {
      payload = JSON.parse(req.body.toString("utf8"));
    } catch (error) {
      if (error instanceof SyntaxError) {
        throw new AppError(400, "JSON do webhook inválido");
      }
      throw error;
    }

    await assinaturaService.processarWebhook(payload);
    res.status(200).json({ ok: true });
  },
};
