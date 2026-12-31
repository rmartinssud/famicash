-- Conferir extrato: só o resumo da conferência (o arquivo nunca é guardado)

-- CreateTable
CREATE TABLE "statement_checks" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "createdById" TEXT,
    "kind" TEXT NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "invoiceMonth" TEXT,
    "result" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "statement_checks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "statement_checks_householdId_accountId_createdAt_idx" ON "statement_checks"("householdId", "accountId", "createdAt");

-- AddForeignKey
ALTER TABLE "statement_checks" ADD CONSTRAINT "statement_checks_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "households"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "statement_checks" ADD CONSTRAINT "statement_checks_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "financial_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
