import { describe, it, expect } from "vitest";
import type { Agent } from "supertest";
import { createApp } from "../src/app.js";
import { familiaLogada, usuarioLogado } from "./helpers.js";

const app = createApp();

async function cenario(nome: string) {
  const { agent, categoria } = await familiaLogada(app, nome);
  const banco = (await agent.post("/api/accounts").send({ name: "Itaú", type: "BANK", initialBalance: "5000" })).body.id as string;
  const cartao = (
    await agent.post("/api/cards").send({ name: "Nubank", brand: "MASTERCARD", creditLimit: "5000", closingDay: 25, dueDay: 5, color: "#820ad1" })
  ).body.id as string;
  // 600,64 em 2x → 300,32 + 300,32 (faturas 2026-12 e 2027-01)
  const compra = await agent.post("/api/card-expenses").send({
    cardId: cartao,
    categoryId: categoria("Lazer"),
    description: "Geladeira",
    amount: "600.64",
    date: "2026-11-10",
    installments: 2,
    invoiceMonth: "2026-12",
  });
  expect(compra.status).toBe(201);
  const parcelas = compra.body.installments as { id: string; amount: string; invoiceMonth: string }[];
  return { agent, banco, cartao, categoria, purchaseId: compra.body.purchaseId as string, parcelas };
}

describe("ajustar o valor de uma parcela da compra no cartão", () => {
  it("muda só a parcela escolhida; o total da compra vira a soma; a outra fatura não muda", async () => {
    const { agent, cartao, purchaseId, parcelas } = await cenario("Ajuste Parcela");
    expect(parcelas.map((p) => p.amount)).toEqual(["300.32", "300.32"]);
    const [p1, p2] = parcelas;

    const r = await agent.patch(`/api/card-expenses/${purchaseId}/installments/${p2.id}`).send({ amount: "300.31" });
    expect(r.status).toBe(200);
    const depois = r.body.installments as { id: string; amount: string; invoiceMonth: string; installmentNumber: number }[];
    expect(depois.find((p) => p.id === p1.id)?.amount).toBe("300.32");
    expect(depois.find((p) => p.id === p2.id)?.amount).toBe("300.31");
    expect(depois.find((p) => p.id === p2.id)?.installmentNumber).toBe(2);

    expect((await agent.get(`/api/cards/${cartao}/invoices/2026-12`)).body.total).toBe("300.32");
    expect((await agent.get(`/api/cards/${cartao}/invoices/2027-01`)).body.total).toBe("300.31");
    // Total da compra = soma das parcelas
    expect((await agent.get(`/api/cards/${cartao}`)).body.usedLimit).toBe("600.63");
  });

  it("editar só os detalhes depois mantém o ajuste; mudar o total divide de novo", async () => {
    const { agent, cartao, categoria, purchaseId, parcelas } = await cenario("Ajuste Detalhes");
    await agent.patch(`/api/card-expenses/${purchaseId}/installments/${parcelas[1].id}`).send({ amount: "300.31" });
    const base = { cardId: cartao, categoryId: categoria("Lazer"), date: "2026-11-10", installments: 2, invoiceMonth: "2026-12" };

    const soDescricao = await agent.put(`/api/card-expenses/${purchaseId}`).send({ ...base, amount: "600.63", description: "Geladeira nova" });
    expect(soDescricao.status).toBe(200);
    expect(soDescricao.body.installments.map((p: { amount: string }) => p.amount)).toEqual(["300.32", "300.31"]);
    expect(soDescricao.body.installments[0].description).toBe("Geladeira nova");

    const novoTotal = await agent.put(`/api/card-expenses/${purchaseId}`).send({ ...base, amount: "600.64", description: "Geladeira nova" });
    expect(novoTotal.status).toBe(200);
    expect(novoTotal.body.installments.map((p: { amount: string }) => p.amount)).toEqual(["300.32", "300.32"]);
  });

  it("valida o valor, a parcela e a fatura paga", async () => {
    const { agent, banco, cartao, purchaseId, parcelas } = await cenario("Ajuste Validação");
    const url = `/api/card-expenses/${purchaseId}/installments/${parcelas[0].id}`;
    expect((await agent.patch(url).send({ amount: "0" })).status).toBe(400);
    expect((await agent.patch(url).send({ amount: "-1" })).status).toBe(400);
    expect((await agent.patch(url).send({ amount: "10.123" })).status).toBe(400);
    expect((await agent.patch(`/api/card-expenses/${purchaseId}/installments/nao-existe`).send({ amount: "10" })).status).toBe(404);

    // Compra à vista: edita o valor total, não a parcela
    const avista = await agent.post("/api/card-expenses").send({ cardId: cartao, description: "Pão", amount: "10", date: "2026-11-10", invoiceMonth: "2026-12" });
    expect((await agent.patch(`/api/card-expenses/${avista.body.purchaseId}/installments/${avista.body.installments[0].id}`).send({ amount: "9" })).status).toBe(400);

    // Fatura de 2026-12 paga: a parcela dela fica travada; a de 2027-01 continua ajustável
    expect((await agent.post(`/api/cards/${cartao}/invoices/2026-12/pay`).send({ accountId: banco, date: "2026-12-05" })).status).toBe(201);
    expect((await agent.patch(url).send({ amount: "300.30" })).status).toBe(409);
    expect((await agent.patch(`/api/card-expenses/${purchaseId}/installments/${parcelas[1].id}`).send({ amount: "300.31" })).status).toBe(200);
  });

  it("VIEWER não pode ajustar; parcela de outra família não é encontrada", async () => {
    const { agent, purchaseId, parcelas } = await cenario("Ajuste Leitor");
    const url = `/api/card-expenses/${purchaseId}/installments/${parcelas[0].id}`;

    const leitor = await usuarioLogado(app, "Leitor");
    const conv = await agent.post("/api/family/invites").send({ role: "VIEWER" });
    expect(conv.status).toBe(201);
    const token = conv.body.url.split("/convite/")[1];
    expect((await leitor.agent.post(`/api/invites/${token}/accept`)).status).toBe(200);
    expect((await leitor.agent.patch(url).send({ amount: "300.31" })).status).toBe(403);

    const outro = await familiaLogada(app, "Outra Família");
    expect((await (outro.agent as Agent).patch(url).send({ amount: "300.31" })).status).toBe(404);

    const compra = await agent.get(`/api/card-expenses/${purchaseId}`);
    expect(compra.body.installments.map((p: { amount: string }) => p.amount)).toEqual(["300.32", "300.32"]);
  });
});
