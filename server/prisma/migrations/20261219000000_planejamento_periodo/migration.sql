-- Planejamento do mês e do trimestre (sem IA)

-- CreateEnum
CREATE TYPE "PeriodPlanType" AS ENUM ('MONTHLY', 'QUARTERLY');

-- CreateEnum
CREATE TYPE "PeriodPlanStatus" AS ENUM ('DRAFT', 'ACTIVE', 'CLOSED');

-- CreateEnum
CREATE TYPE "PeriodPlanLineKind" AS ENUM ('INCOME', 'FIXED', 'VARIABLE', 'RESERVE', 'GOAL');

-- CreateTable
CREATE TABLE "period_plans" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "period" "PeriodPlanType" NOT NULL DEFAULT 'MONTHLY',
    "startMonth" TEXT NOT NULL,
    "status" "PeriodPlanStatus" NOT NULL DEFAULT 'DRAFT',
    "reserveGoalId" TEXT,
    "activatedAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "period_plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "period_plan_lines" (
    "id" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "kind" "PeriodPlanLineKind" NOT NULL,
    "categoryId" TEXT,
    "goalId" TEXT,
    "amount" DECIMAL(12,2) NOT NULL,

    CONSTRAINT "period_plan_lines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "period_plans_householdId_status_idx" ON "period_plans"("householdId", "status");

-- CreateIndex
CREATE INDEX "period_plan_lines_planId_month_idx" ON "period_plan_lines"("planId", "month");

-- CreateIndex
CREATE INDEX "period_plan_lines_categoryId_idx" ON "period_plan_lines"("categoryId");

-- CreateIndex
CREATE INDEX "period_plan_lines_goalId_idx" ON "period_plan_lines"("goalId");

-- AddForeignKey
ALTER TABLE "period_plans" ADD CONSTRAINT "period_plans_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "households"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "period_plans" ADD CONSTRAINT "period_plans_reserveGoalId_fkey" FOREIGN KEY ("reserveGoalId") REFERENCES "goals"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "period_plan_lines" ADD CONSTRAINT "period_plan_lines_planId_fkey" FOREIGN KEY ("planId") REFERENCES "period_plans"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "period_plan_lines" ADD CONSTRAINT "period_plan_lines_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "categories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "period_plan_lines" ADD CONSTRAINT "period_plan_lines_goalId_fkey" FOREIGN KEY ("goalId") REFERENCES "goals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

