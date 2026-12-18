-- Projetos de compra (planejamento, sem IA)

-- CreateEnum
CREATE TYPE "PurchasePayment" AS ENUM ('CASH', 'INSTALLMENTS');

-- CreateEnum
CREATE TYPE "PurchaseProjectStatus" AS ENUM ('PLANNED', 'PURCHASED', 'ARCHIVED');

-- CreateTable
CREATE TABLE "purchase_projects" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "position" INTEGER NOT NULL DEFAULT 0,
    "urgent" BOOLEAN NOT NULL DEFAULT false,
    "payment" "PurchasePayment" NOT NULL DEFAULT 'CASH',
    "installments" INTEGER NOT NULL DEFAULT 1,
    "status" "PurchaseProjectStatus" NOT NULL DEFAULT 'PLANNED',
    "estimatedAmount" DECIMAL(12,2),
    "purchasedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

CONSTRAINT "purchase_projects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_project_items" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "unitPrice" DECIMAL(12,2) NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,

CONSTRAINT "purchase_project_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_plan_settings" (
    "householdId" TEXT NOT NULL,
    "ceilingPercent" INTEGER NOT NULL DEFAULT 30,
    "emergencyGoalId" TEXT,

CONSTRAINT "purchase_plan_settings_pkey" PRIMARY KEY ("householdId")
);

-- CreateIndex
CREATE INDEX "purchase_projects_householdId_status_position_idx" ON "purchase_projects"("householdId", "status", "position");

-- CreateIndex
CREATE INDEX "purchase_project_items_projectId_idx" ON "purchase_project_items"("projectId");

-- AddForeignKey
ALTER TABLE "purchase_projects" ADD CONSTRAINT "purchase_projects_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "households"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_project_items" ADD CONSTRAINT "purchase_project_items_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "purchase_projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_plan_settings" ADD CONSTRAINT "purchase_plan_settings_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "households"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_plan_settings" ADD CONSTRAINT "purchase_plan_settings_emergencyGoalId_fkey" FOREIGN KEY ("emergencyGoalId") REFERENCES "goals"("id") ON DELETE SET NULL ON UPDATE CASCADE;
