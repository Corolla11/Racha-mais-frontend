-- DropForeignKey
ALTER TABLE "assinatura_pro" DROP CONSTRAINT "assinatura_pro_idGrupo_fkey";
ALTER TABLE "assinatura_pro" DROP CONSTRAINT "assinatura_pro_idUser_fkey";

-- DropIndex
DROP INDEX "assinatura_pro_idGrupo_key";

-- Remove orphan rows without user and deduplicate per idUser (keep active/most recent)
DELETE FROM "assinatura_pro" WHERE "idUser" IS NULL;
DELETE FROM "assinatura_pro" a
USING "assinatura_pro" b
WHERE a."idUser" = b."idUser"
  AND a."id" <> b."id"
  AND (
    (b."status" = 'ATIVA' AND a."status" <> 'ATIVA')
    OR (
      (b."status" = 'ATIVA') = (a."status" = 'ATIVA')
      AND (b."updatedAt" > a."updatedAt" OR (b."updatedAt" = a."updatedAt" AND b."id" > a."id"))
    )
  );

-- AlterTable
ALTER TABLE "assinatura_pro" DROP COLUMN "idGrupo",
ALTER COLUMN "idUser" SET NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "assinatura_pro_idUser_key" ON "assinatura_pro"("idUser");

-- AddForeignKey
ALTER TABLE "assinatura_pro" ADD CONSTRAINT "assinatura_pro_idUser_fkey" FOREIGN KEY ("idUser") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
