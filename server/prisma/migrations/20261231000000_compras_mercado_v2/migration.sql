-- Compras de mercado v2: itens planejados (sem preço), atacado e conferência do cupom (só o resumo)

-- AlterTable
ALTER TABLE "grocery_items" ALTER COLUMN "price" DROP NOT NULL,
ADD COLUMN     "wholesaleMinQty" DECIMAL(10,3),
ADD COLUMN     "wholesalePrice" DECIMAL(12,2);

-- AlterTable
ALTER TABLE "grocery_lists" ADD COLUMN     "receiptCheck" JSONB,
ADD COLUMN     "receiptCheckedAt" TIMESTAMP(3);
