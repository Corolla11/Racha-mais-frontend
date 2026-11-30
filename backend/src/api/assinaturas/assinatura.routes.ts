import { Router } from "express";
import { requireAuth } from "../../middlewares/requireAuth.js";
import { assinaturaController } from "./assinatura.controller.js";

export const assinaturaRoutes = Router();

assinaturaRoutes.use(requireAuth);
assinaturaRoutes.get("/me", assinaturaController.obterDoUsuario);
assinaturaRoutes.post("/pro/checkout", assinaturaController.criarCheckout);
assinaturaRoutes.post("/cancel", assinaturaController.cancelarDoUsuario);
