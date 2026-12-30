import { describe, it, expect, afterEach } from "vitest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { mesAtual } from "../src/lib/money.js";
import { definirProvedorIA, normalizarEtiqueta, type ProvedorIA } from "../src/services/whatsapp/ia.js";
import { familiaLogada, usuarioLogado } from "./helpers.js";

// ─────────────────────────────────────────────
// Compras de mercado: lista compartilhada, permissões por papel, total, meta,
// leitura por foto (IA falsa, foto não guardada) e finalizar criando a despesa.
// ─────────────────────────────────────────────

const app = createApp();
const DIA = 86_400_000;
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 0xff, 0xd9]);

afterEach(() => definirProvedorIA(undefined));

async function entrarComo(householdId: string, nome: string, role: "MEMBER" | "VIEWER") {
  const u = await usuarioLogado(app, nome);
  const user = await prisma.user.findUniqueOrThrow({ where: { email: u.email } });
  await prisma.householdMember.create({ data: { householdId, userId: user.id, role } });
  return { agent: u.agent, h: { "X-Household-Id": householdId }, userId: user.id };
}

describe("compras de mercado: lista compartilhada", () => {
  it("dono e membro editam a mesma lista; leitor só vê; outra família não acessa", async () => {
    const f = await familiaLogada(app, "Robson Dono");
    const esposa = await entrarComo(f.householdId, "Paty Membro", "MEMBER");
    const leitor = await entrarComo(f.householdId, "Leitor Visto", "VIEWER");

    const nova = await f.agent.post("/api/grocery-lists").send({});
    expect(nova.status, JSON.stringify(nova.body)).toBe(201);
    expect(nova.body).toMatchObject({ status: "ACTIVE", total: "0.00", budget: null, level: null, itemCount: 0 });
    expect(nova.body.name).toMatch(/^Mercado \d{2}\/\d{2}$/);
    const id = nova.body.id as string;

    // Dono adiciona; a esposa vê o item com quem adicionou e adiciona outro (kg com decimais)
    const a = await f.agent.post(`/api/grocery-lists/${id}/items`).send({ name: "Arroz 5 kg", price: "27.90", quantity: 2 });
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    expect(a.body.items[0]).toMatchObject({ name: "Arroz 5 kg", price: "27.90", quantity: "2", total: "55.80" });
    expect(a.body.items[0].createdBy.name).toBe("Robson Dono");

    const visto = await esposa.agent.get(`/api/grocery-lists/${id}`).set(esposa.h);
    expect(visto.status).toBe(200);
    expect(visto.body.items).toHaveLength(1);

    const b = await esposa.agent.post(`/api/grocery-lists/${id}/items`).set(esposa.h).send({ name: "Tomate", price: "8.99", quantity: "1,255", unit: "kg" });
    expect(b.status, JSON.stringify(b.body)).toBe(201);
    const tomate = b.body.items.find((i: { name: string }) => i.name === "Tomate");
    expect(tomate).toMatchObject({ quantity: "1.255", unit: "kg", total: "11.28" });
    expect(tomate.createdBy.name).toBe("Paty Membro");
    expect(b.body.total).toBe("67.08");

    // Leitor vê, mas não mexe em nada
    expect((await leitor.agent.get(`/api/grocery-lists/${id}`).set(leitor.h)).body.total).toBe("67.08");
    expect((await leitor.agent.get("/api/grocery-lists").set(leitor.h)).body.lists).toHaveLength(1);
    expect((await leitor.agent.post("/api/grocery-lists").set(leitor.h).send({})).status).toBe(403);
    expect((await leitor.agent.post(`/api/grocery-lists/${id}/items`).set(leitor.h).send({ name: "X", price: "1" })).status).toBe(403);
    expect((await leitor.agent.delete(`/api/grocery-lists/${id}/items/${tomate.id}`).set(leitor.h)).status).toBe(403);
    expect((await leitor.agent.post(`/api/grocery-lists/${id}/finish`).set(leitor.h).send({})).status).toBe(403);
    expect((await leitor.agent.post("/api/grocery-lists/read-photo").set(leitor.h).set("Content-Type", "image/jpeg").send(JPG)).status).toBe(403);

    // Outra família: 404
    const outra = await familiaLogada(app);
    expect((await outra.agent.get(`/api/grocery-lists/${id}`)).status).toBe(404);
    expect((await outra.agent.post(`/api/grocery-lists/${id}/items`).send({ name: "X", price: "1" })).status).toBe(404);
    expect((await outra.agent.get("/api/grocery-lists")).body.lists).toHaveLength(0);
  });

  it("edita preço (fica o último) e quantidade, marca, apaga e valida", async () => {
    const f = await familiaLogada(app);
    const id = (await f.agent.post("/api/grocery-lists").send({ name: "Guanabara" })).body.id;
    const r = await f.agent.post(`/api/grocery-lists/${id}/items`).send({ name: "Leite", price: "4.99" });
    const item = r.body.items[0];
    expect(item.quantity).toBe("1");

    const e = await f.agent.patch(`/api/grocery-lists/${id}/items/${item.id}`).send({ price: "5.49", quantity: 6, name: "Leite integral 1 L", checked: true });
    expect(e.status).toBe(200);
    expect(e.body.items[0]).toMatchObject({ price: "5.49", quantity: "6", name: "Leite integral 1 L", checked: true, total: "32.94" });
    expect(e.body.total).toBe("32.94");

    // Validações
    expect((await f.agent.post(`/api/grocery-lists/${id}/items`).send({ name: "", price: "1" })).status).toBe(400);
    expect((await f.agent.post(`/api/grocery-lists/${id}/items`).send({ name: "X", price: "0" })).status).toBe(400);
    expect((await f.agent.post(`/api/grocery-lists/${id}/items`).send({ name: "X", price: "1", quantity: 0 })).status).toBe(400);
    expect((await f.agent.post(`/api/grocery-lists/${id}/items`).send({ name: "X", price: "1", quantity: "1.2345" })).status).toBe(400);

    const d = await f.agent.delete(`/api/grocery-lists/${id}/items/${item.id}`);
    expect(d.status).toBe(200);
    expect(d.body).toMatchObject({ total: "0.00", items: [] });
    expect((await f.agent.delete(`/api/grocery-lists/${id}/items/${item.id}`)).status).toBe(404);
  });

  it("meta: nível ok, perto (80%) e estourou (100%), visível para todos", async () => {
    const f = await familiaLogada(app);
    const membro = await entrarComo(f.householdId, "Luiza", "MEMBER");
    const id = (await f.agent.post("/api/grocery-lists").send({ budget: "100" })).body.id;

    let r = await f.agent.post(`/api/grocery-lists/${id}/items`).send({ name: "Carne", price: "79.99" });
    expect(r.body).toMatchObject({ budget: "100.00", percent: 79, level: "ok" });
    r = await f.agent.post(`/api/grocery-lists/${id}/items`).send({ name: "Bala", price: "0.01" });
    expect(r.body).toMatchObject({ total: "80.00", percent: 80, level: "perto" });
    r = await membro.agent.post(`/api/grocery-lists/${id}/items`).set(membro.h).send({ name: "Queijo", price: "20" });
    expect(r.body).toMatchObject({ percent: 100, level: "estourou" });
    expect((await membro.agent.get(`/api/grocery-lists/${id}`).set(membro.h)).body.level).toBe("estourou");

    // Mudar e tirar a meta
    expect((await f.agent.patch(`/api/grocery-lists/${id}`).send({ budget: "200" })).body).toMatchObject({ percent: 50, level: "ok" });
    expect((await f.agent.patch(`/api/grocery-lists/${id}`).send({ budget: null })).body).toMatchObject({ budget: null, level: null });
  });
});

describe("compras de mercado: finalizar", () => {
  it("sem despesa: fecha a lista, vai para o histórico e trava edições", async () => {
    const f = await familiaLogada(app);
    const id = (await f.agent.post("/api/grocery-lists").send({})).body.id;
    await f.agent.post(`/api/grocery-lists/${id}/items`).send({ name: "Pão", price: "10" });
    const antes = await prisma.transaction.count({ where: { householdId: f.householdId } });

    const fim = await f.agent.post(`/api/grocery-lists/${id}/finish`).send({});
    expect(fim.status).toBe(200);
    expect(fim.body).toMatchObject({ status: "FINISHED", transactionId: null, total: "10.00" });
    expect(fim.body.finishedAt).toBeTruthy();
    expect(await prisma.transaction.count({ where: { householdId: f.householdId } })).toBe(antes);

    expect((await f.agent.get("/api/grocery-lists")).body.lists).toHaveLength(0);
    expect((await f.agent.get("/api/grocery-lists?status=FINISHED")).body.lists[0]).toMatchObject({ id, total: "10.00" });
    expect((await f.agent.post(`/api/grocery-lists/${id}/items`).send({ name: "X", price: "1" })).status).toBe(409);
    expect((await f.agent.post(`/api/grocery-lists/${id}/finish`).send({})).status).toBe(409);
  });

  it("com despesa na conta: cria uma despesa com o total, categoria e data escolhidas", async () => {
    const f = await familiaLogada(app);
    const id = (await f.agent.post("/api/grocery-lists").send({ name: "Mercado do mês" })).body.id;
    await f.agent.post(`/api/grocery-lists/${id}/items`).send({ name: "Arroz", price: "27.90", quantity: 2 });
    await f.agent.post(`/api/grocery-lists/${id}/items`).send({ name: "Banana", price: "6.49", quantity: "1.5", unit: "kg" });

    // Lista vazia ou categoria de receita: recusa
    const vazia = (await f.agent.post("/api/grocery-lists").send({})).body.id;
    expect((await f.agent.post(`/api/grocery-lists/${vazia}/finish`).send({ expense: { accountId: f.carteiraId, date: "2026-12-29" } })).status).toBe(400);
    expect((await f.agent.post(`/api/grocery-lists/${id}/finish`).send({ expense: { accountId: f.carteiraId, categoryId: f.categoria("Salário"), date: "2026-12-29" } })).status).toBe(400);

    const fim = await f.agent.post(`/api/grocery-lists/${id}/finish`).send({ expense: { accountId: f.carteiraId, categoryId: f.categoria("Mercado"), date: "2026-12-29" } });
    expect(fim.status, JSON.stringify(fim.body)).toBe(200);
    expect(fim.body.total).toBe("65.54"); // 55,80 + 9,74 (6,49 × 1,5 = 9,735)
    const t = await prisma.transaction.findUniqueOrThrow({ where: { id: fim.body.transactionId } });
    expect(t).toMatchObject({ type: "EXPENSE", accountId: f.carteiraId, categoryId: f.categoria("Mercado"), description: "Mercado do mês", status: "CONFIRMED", invoiceMonth: null });
    expect(t.amount.toFixed(2)).toBe("65.54");

    // Aparece nos lançamentos do mês como uma despesa normal
    const lista = await f.agent.get("/api/transactions?month=2026-12");
    expect(lista.body.some((x: { id: string }) => x.id === t.id)).toBe(true);
  });

  it("com despesa no cartão: vai para a fatura certa (regra do fechamento)", async () => {
    const f = await familiaLogada(app);
    const cartao = (await f.agent.post("/api/cards").send({ name: "Santander", brand: "VISA", creditLimit: "5000", closingDay: 24, dueDay: 30, color: "#cc092f" })).body.id;
    const id = (await f.agent.post("/api/grocery-lists").send({})).body.id;
    await f.agent.post(`/api/grocery-lists/${id}/items`).send({ name: "Café", price: "19.90" });
    const fim = await f.agent.post(`/api/grocery-lists/${id}/finish`).send({ expense: { accountId: cartao, date: "2026-10-25", description: "Mercado Assaí" } });
    expect(fim.status, JSON.stringify(fim.body)).toBe(200);
    const t = await prisma.transaction.findUniqueOrThrow({ where: { id: fim.body.transactionId } });
    expect(t).toMatchObject({ accountId: cartao, invoiceMonth: "2026-11", description: "Mercado Assaí" });
    expect(t.purchaseId).toBeTruthy();
  });
});

describe("compras de mercado: leitura por foto", () => {
  const falso = (over: Partial<ProvedorIA> = {}): ProvedorIA => ({
    nome: "falso",
    transcrever: async () => "",
    lerComprovante: async () => ({ valor: null, data: null, estabelecimento: null, categoriaSugerida: null, tipo: null }),
    lerEtiqueta: async (img, mime) => {
      expect(mime).toBe("image/jpeg");
      expect(img.length).toBe(JPG.length);
      return { nome: "Feijão Camil 1 kg", preco: "8.79", unidade: null };
    },
    ...over,
  });

  it("lê nome e preço, conta 1 mensagem de IA e não guarda a foto", async () => {
    definirProvedorIA(falso());
    const f = await familiaLogada(app);
    const anexos = await prisma.transactionAttachment.count();
    const r = await f.agent.post("/api/grocery-lists/read-photo").set("Content-Type", "image/jpeg").send(JPG);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toEqual({ name: "Feijão Camil 1 kg", price: "8.79", unit: null, wholesalePrice: null, wholesaleMinQty: null });
    const uso = await prisma.aiUsage.findUnique({ where: { householdId_month: { householdId: f.householdId, month: mesAtual() } } });
    expect(uso?.count).toBe(1);
    expect(await prisma.transactionAttachment.count()).toBe(anexos);

    // Não é foto
    expect((await f.agent.post("/api/grocery-lists/read-photo").set("Content-Type", "application/pdf").send(JPG)).status).toBe(400);
  });

  it("IA falhou: 502 com dica de digitar; sem IA: 503", async () => {
    definirProvedorIA(falso({ lerEtiqueta: async () => { throw new Error("quebrou"); } }));
    const f = await familiaLogada(app);
    const r = await f.agent.post("/api/grocery-lists/read-photo").set("Content-Type", "image/jpeg").send(JPG);
    expect(r.status).toBe(502);
    expect(r.body.error).toContain("digite");
    definirProvedorIA(null);
    expect((await f.agent.post("/api/grocery-lists/read-photo").set("Content-Type", "image/jpeg").send(JPG)).status).toBe(503);
  });

  it("respeita a cota de IA do plano (Família: 300 por mês)", async () => {
    definirProvedorIA(falso());
    const f = await familiaLogada(app);
    await prisma.household.update({ where: { id: f.householdId }, data: { trialEndsAt: new Date(Date.now() - DIA), plan: "FAMILIA", planEndsAt: new Date(Date.now() + 30 * DIA) } });
    await prisma.aiUsage.create({ data: { householdId: f.householdId, month: mesAtual(), count: 300 } });
    const r = await f.agent.post("/api/grocery-lists/read-photo").set("Content-Type", "image/jpeg").send(JPG);
    expect(r.status).toBe(403);
    expect(r.body).toMatchObject({ code: "LIMITE_PLANO", upgrade: true });
  });

  it("normaliza o que a IA devolve", () => {
    expect(normalizarEtiqueta({ nome: "  Óleo Soya 900 ml ", preco: "R$ 7,49", unidade: "" })).toEqual({ nome: "Óleo Soya 900 ml", preco: "7.49", unidade: null, precoAtacado: null, qtdMinAtacado: null });
    expect(normalizarEtiqueta({ nome: "", preco: "0", unidade: "kg" })).toEqual({ nome: null, preco: null, unidade: "kg", precoAtacado: null, qtdMinAtacado: null });
    expect(normalizarEtiqueta({ nome: "X", preco: 12.5, unidade: null }).preco).toBe("12.50");
  });
});
