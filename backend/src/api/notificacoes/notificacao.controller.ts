import { timingSafeEqual } from "node:crypto";
import type { Request, Response } from "express";
import { z } from "zod";
import { AppError } from "../../errors/AppError.js";
import { notificacaoService } from "./notificacao.service.js";
import { tarefaService } from "../tarefas/tarefa.service.js";

export function verificarCronSecret(authorization: string | undefined): boolean {
  const esperado = process.env.CRON_SECRET?.trim();
  if (!esperado || !authorization?.startsWith("Bearer ")) return false;
  const recebido = authorization.slice("Bearer ".length);
  const bufA = Buffer.from(recebido);
  const bufB = Buffer.from(esperado);
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

const listarNotificacoesSchema = z.object({
  naoLidas: z.enum(["true", "false"]).optional(),
  pagina: z.coerce.number().int().min(1).default(1),
  limite: z.coerce.number().int().min(1).max(100).default(20),
});

const salvarPreferenciasSchema = z
  .object({
    notificarDespesas: z.boolean("notificarDespesas deve ser booleano"),
  })
  .strict();

export const notificacaoController = {
  async listar(req: Request, res: Response) {
    const query = listarNotificacoesSchema.safeParse(req.query);
    if (!query.success) throw new AppError(400, "Parâmetros de consulta inválidos");
    res.json(
      await notificacaoService.listar(res.locals.user.id, {
        naoLidas: query.data.naoLidas === "true",
        pagina: query.data.pagina,
        limite: query.data.limite,
      }),
    );
  },

  async marcarLida(req: Request, res: Response) {
    await notificacaoService.marcarLida(
      res.locals.user.id,
      String(req.params.id),
    );
    res.status(204).send();
  },

  async marcarTodasLidas(_req: Request, res: Response) {
    const resultado = await notificacaoService.marcarTodasLidas(
      res.locals.user.id,
    );
    res.json({ atualizadas: resultado.count });
  },

  async salvarPreferencias(req: Request, res: Response) {
    const { notificarDespesas } = salvarPreferenciasSchema.parse(req.body);
    res.json(
      await notificacaoService.salvarPreferencias(
        res.locals.user.id,
        notificarDespesas,
      ),
    );
  },

  async executarCronLembretes(req: Request, res: Response) {
    if (!verificarCronSecret(req.get("authorization"))) {
      return res.status(401).json({ error: "Não autorizado" });
    }
    const recorrentes = await tarefaService.gerarTarefasRecorrentes();
    const resultado = await notificacaoService.emitirLembretesDePrazo();
    res.status(200).json({
      ok: true,
      count: resultado.count,
      recorrentesCriadas: recorrentes.criadas,
    });
  },
};
