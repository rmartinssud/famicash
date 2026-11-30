import { describe, it, expect } from "vitest";
import { createApp } from "../src/app.js";
import { familiaLogada } from "./helpers.js";

const app = createApp();

async function cenario(nome: string) {
  const { agent, categoria } = await familiaLogada(app, nome);
  const banco = (await agent.post("/api/accounts").send({ name: "Itaú", type: "BANK", initialBalance: "5000" })).body.id as string;
  const cartao = (
    await agent.post("/api/cards").send({ name: "Nubank", brand: "MASTERCARD", creditLimit: "2000", closingDay: 25, dueDay: 5, color: "#820ad1" })
  ).body.id as string;
  return { agent, banco, cartao, categoriaLazer: categoria("Lazer") };
}

describe("estorno e reembolso de compras no cartão", () => {
  it("estorno parcial ou total abate a fatura, libera limite e reduz despesa no resumo", async () => {
    const { agent, cartao, categoriaLazer } = await cenario("Estorno Avulso");
    const compra = await agent.post("/api/card-expenses").send({
      cardId: cartao,
      categoryId: categoriaLazer,
      description: "Tênis",
      amount: "300",
      date: "2026-11-10",
      invoiceMonth: "2026-12",
    });
    expect(compra.status).toBe(201);
    const purchaseId = compra.body.purchaseId as string;

    const estorno = await agent.post(`/api/card-expenses/${purchaseId}/refund`).send({
      amount: "120",
      invoiceMonth: "2026-12",
      date: "2026-11-15",
      description: "Estorno: Tênis",
      categoryId: categoriaLazer,
    });
    expect(estorno.status).toBe(201);
    expect(estorno.body.amount).toBe("-120.00");

    const fatura = await agent.get(`/api/cards/${cartao}/invoices/2026-12`);
    expect(fatura.body.total).toBe("180.00");
    expect(fatura.body.remaining).toBe("180.00");

    const cardInfo = await agent.get(`/api/cards/${cartao}`);
    expect(cardInfo.body.usedLimit).toBe("180.00");

    const resumo = await agent.get("/api/summary?month=2026-12");
    expect(resumo.body.expense).toBe("180.00");
  });

  it("assinatura/parcelamento recorrente: estorno único dos meses restantes na fatura atual mantém parcelas futuras", async () => {
    const { agent, banco, cartao, categoriaLazer } = await cenario("Estorno Canva");
    // 4x de R$ 50,00 (2026-10, 2026-11, 2026-12, 2027-01)
    const compra = await agent.post("/api/card-expenses").send({
      cardId: cartao,
      categoryId: categoriaLazer,
      description: "Canva Anual",
      amount: "200",
      date: "2026-10-05",
      installments: 4,
      invoiceMonth: "2026-10",
    });
    expect(compra.status).toBe(201);
    const purchaseId = compra.body.purchaseId as string;

    // Fatura de 2026-10 já foi paga
    const pag = await agent.post(`/api/cards/${cartao}/invoices/2026-10/pay`).send({ accountId: banco, date: "2026-10-05" });
    expect(pag.status).toBe(201);

    // Cancelamento em novembro: estorna os 3 meses restantes (R$ 150,00) de uma vez na fatura de 2026-11
    const estorno = await agent.post(`/api/card-expenses/${purchaseId}/refund`).send({
      amount: "150",
      invoiceMonth: "2026-11",
      date: "2026-11-20",
      description: "Estorno: Canva Anual",
      categoryId: categoriaLazer,
    });
    expect(estorno.status).toBe(201);

    // Fatura de novembro fica com R$ 50 - R$ 150 = -R$ 100,00 (remaining 0.00)
    const fatNov = await agent.get(`/api/cards/${cartao}/invoices/2026-11`);
    expect(fatNov.body.total).toBe("-100.00");
    expect(fatNov.body.remaining).toBe("0.00");

    // Parcelas de dezembro e janeiro continuam intactas nas faturas futuras
    const fatDez = await agent.get(`/api/cards/${cartao}/invoices/2026-12`);
    expect(fatDez.body.total).toBe("50.00");
    const fatJan = await agent.get(`/api/cards/${cartao}/invoices/2027-01`);
    expect(fatJan.body.total).toBe("50.00");

    // Saldo líquido do cartão: 200 comprado - 50 pago - 150 estornado = 0.00 usado
    const cardInfo = await agent.get(`/api/cards/${cartao}`);
    expect(cardInfo.body.usedLimit).toBe("0.00");
  });

  it("permite editar e apagar estorno, mas bloqueia se a fatura já tiver pagamento", async () => {
    const { agent, banco, cartao, categoriaLazer } = await cenario("Editar Estorno");
    const compra = await agent.post("/api/card-expenses").send({
      cardId: cartao,
      categoryId: categoriaLazer,
      description: "Mercado",
      amount: "200",
      date: "2026-11-10",
      invoiceMonth: "2026-12",
    });
    const estorno = await agent.post(`/api/card-expenses/${compra.body.purchaseId}/refund`).send({
      amount: "50",
      invoiceMonth: "2026-12",
      date: "2026-11-12",
      description: "Estorno: Mercado",
      categoryId: categoriaLazer,
    });
    expect(estorno.status).toBe(201);

    const editado = await agent.patch(`/api/card-expenses/refunds/${estorno.body.id}`).send({
      amount: "80",
      invoiceMonth: "2026-12",
      date: "2026-11-12",
      description: "Estorno parcial: Mercado",
      categoryId: categoriaLazer,
    });
    expect(editado.status).toBe(200);
    expect(editado.body.amount).toBe("-80.00");

    // Paga a fatura de dezembro (restante R$ 120)
    const pag = await agent.post(`/api/cards/${cartao}/invoices/2026-12/pay`).send({ accountId: banco, date: "2026-12-05" });
    expect(pag.status).toBe(201);

    // Tentar apagar estorno em fatura já paga retorna 409
    const delTravado = await agent.delete(`/api/card-expenses/refunds/${estorno.body.id}`);
    expect(delTravado.status).toBe(409);

    // Desfaz o pagamento e apaga o estorno
    await agent.delete(`/api/transactions/${pag.body.id}`);
    const delOk = await agent.delete(`/api/card-expenses/refunds/${estorno.body.id}`);
    expect(delOk.status).toBe(204);
  });
});
