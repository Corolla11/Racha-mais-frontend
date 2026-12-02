-- CreateEnum
CREATE TYPE "RecorrenciaTarefa" AS ENUM ('nenhuma', 'semanal', 'mensal');

-- AlterTable
ALTER TABLE "tarefa"
ADD COLUMN "recorrencia" "RecorrenciaTarefa" NOT NULL DEFAULT 'nenhuma',
ADD COLUMN "proximaGeracaoEm" TIMESTAMP(3),
ADD COLUMN "chaveRecorrencia" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "tarefa_chaveRecorrencia_key" ON "tarefa"("chaveRecorrencia");

-- CreateIndex
CREATE INDEX "tarefa_proximaGeracaoEm_idx" ON "tarefa"("proximaGeracaoEm");
