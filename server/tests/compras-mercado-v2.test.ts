import { describe, it, expect, afterEach } from "vitest";
import { Prisma } from "@prisma/client";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { mesAtual } from "../src/lib/money.js";
import { definirProvedorIA, normalizarCupom, normalizarEtiqueta, type DadosCupom, type ProvedorIA } from "../src/services/whatsapp/ia.js";
import { compararCupom, precoDoItem } from "../src/services/comprasMercado.js";
import { familiaLogada, usuarioLogado } from "./helpers.js";

// ─────────────────────────────────────────────
// Compras de mercado v2: lista planejada (sem preço), atacado, plano Grátis x pagos
// e conferência do cupom fiscal (IA falsa; nada é guardado além do resumo).
// ─────────────────────────────────────────────

const app = createApp();
const DIA = 86_400_000;
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 0xff, 0xd9]);
const d = (v: string | number) => new Prisma.Decimal(v);

afterEach(() => definirProvedorIA(undefined));

async function entrarComo(householdId: string, nome: string, role: "MEMBER" | "VIEWER") {
  const u = await usuarioLogado(app, nome);
  const user = await prisma.user.findUniqueOrThrow({ where: { email: u.email } });
  await prisma.householdMember.create({ data: { householdId, userId: user.id, role } });
  return { agent: u.agent, h: { "X-Household-Id": householdId }, userId: user.id };
}

const paraGratis = (householdId: string) =>
  prisma.household.update({ where: { id: householdId }, data: { trialEndsAt: new Date(Date.now() - DIA), plan: "GRATIS", planEndsAt: null } });

function falso(over: Partial<ProvedorIA> = {}): ProvedorIA {
  return {
    nome: "falso",
    transcrever: async () => "",
    lerComprovante: async () => ({ valor: null, data: null, estabelecimento: null, categoriaSugerida: null, tipo: null }),
    lerEtiqueta: async () => ({ nome: "Leite Italac 1 L", preco: "5.49", unidade: "1 L", precoAtacado: "4.99", qtdMinAtacado: "6" }),
    ...over,
  };
}

describe("compras v2: lista planejada", () => {
  it("adiciona itens só com o nome (a comprar), depois dá preço e quantidade", async () => {
    const f = await familiaLogada(app);
    const id = (await f.agent.post("/api/grocery-lists").send({ name: "Mercado do mês" })).body.id;

    for (const name of ["Arroz", "Feijão", "Leite"]) {
      const r = await f.agent.post(`/api/grocery-lists/${id}/items`).send({ name });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
    }
    let l = (await f.agent.get(`/api/grocery-lists/${id}`)).body;
    expect(l).toMatchObject({ total: "0.00", itemCount: 3, pendingCount: 3 });
    expect(l.items[0]).toMatchObject({ name: "Arroz", price: null, pending: true, total: "0.00", quantity: "1" });

    // Com quantidade planejada, ainda sem preço
    const q = await f.agent.post(`/api/grocery-lists/${id}/items`).send({ name: "Ovos", quantity: 2 });
    expect(q.body.items[3]).toMatchObject({ pending: true, quantity: "2" });

    // No mercado: preço e quantidade
    const leite = l.items[2].id;
    l = (await f.agent.patch(`/api/grocery-lists/${id}/items/${leite}`).send({ price: "5.49", quantity: 3, checked: true })).body;
    expect(l.items[2]).toMatchObject({ pending: false, price: "5.49", unitPrice: "5.49", total: "16.47", wholesaleApplied: false });
    expect(l).toMatchObject({ total: "16.47", pendingCount: 3 });

    // Voltar a "a comprar"
    l = (await f.agent.patch(`/api/grocery-lists/${id}/items/${leite}`).send({ price: null })).body;
    expect(l.items[2]).toMatchObject({ pending: true, total: "0.00" });

    // Finalizar com itens a comprar: a despesa é só do que tem preço
    await f.agent.patch(`/api/grocery-lists/${id}/items/${leite}`).send({ price: "5" });
    const fim = await f.agent.post(`/api/grocery-lists/${id}/finish`).send({ expense: { accountId: f.carteiraId, date: "2026-12-30" } });
    expect(fim.status, JSON.stringify(fim.body)).toBe(200);
    const t = await prisma.transaction.findUniqueOrThrow({ where: { id: fim.body.transactionId } });
    expect(t.amount.toFixed(2)).toBe("15.00");
    expect(t.notes).toContain("1 item");
  });
});

describe("compras v2: atacado", () => {
  it("cálculo puro: unitário abaixo do mínimo, atacado a partir dele, dica perto do mínimo", () => {
    const base = { price: d("5.49"), wholesalePrice: d("4.99"), wholesaleMinQty: d(6) };
    expect(precoDoItem({ ...base, quantity: d(2) })).toMatchObject({ wholesaleApplied: false, hint: null });
    expect(precoDoItem({ ...base, quantity: d(2) }).total.toFixed(2)).toBe("10.98");
    const quatro = precoDoItem({ ...base, quantity: d(4) });
    expect(quatro.hint).toEqual({ missing: "2", price: "4.99" });
    const seis = precoDoItem({ ...base, quantity: d(6) });
    expect(seis).toMatchObject({ wholesaleApplied: true, hint: null });
    expect(seis.total.toFixed(2)).toBe("29.94");
    expect(precoDoItem({ ...base, quantity: d(12) }).total.toFixed(2)).toBe("59.88");
    // Mínimo 12: dica a partir de 6 (metade)
    expect(precoDoItem({ ...base, wholesaleMinQty: d(12), quantity: d(6) }).hint).toEqual({ missing: "6", price: "4.99" });
    expect(precoDoItem({ ...base, wholesaleMinQty: d(12), quantity: d(5) }).hint).toBeNull();
    // Sem preço: pendente
    expect(precoDoItem({ ...base, price: null, quantity: d(6) })).toMatchObject({ pending: true });
  });

  it("API: guarda o atacado, recalcula ao mudar a quantidade e valida", async () => {
    const f = await familiaLogada(app);
    const id = (await f.agent.post("/api/grocery-lists").send({})).body.id;
    let r = await f.agent.post(`/api/grocery-lists/${id}/items`).send({ name: "Leite", price: "5.49", quantity: 4, wholesalePrice: "4.99", wholesaleMinQty: 6 });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const item = r.body.items[0];
    expect(item).toMatchObject({ wholesalePrice: "4.99", wholesaleMinQty: "6", wholesaleApplied: false, total: "21.96", wholesaleHint: { missing: "2", price: "4.99" } });

    r = await f.agent.patch(`/api/grocery-lists/${id}/items/${item.id}`).send({ quantity: 6 });
    expect(r.body.items[0]).toMatchObject({ wholesaleApplied: true, unitPrice: "4.99", total: "29.94", wholesaleHint: null });
    expect(r.body.total).toBe("29.94");

    // Tirar o atacado
    r = await f.agent.patch(`/api/grocery-lists/${id}/items/${item.id}`).send({ wholesalePrice: null, wholesaleMinQty: null });
    expect(r.body.items[0]).toMatchObject({ wholesalePrice: null, total: "32.94" });

    // Só um dos dois, ou mínimo 1: 400
    expect((await f.agent.patch(`/api/grocery-lists/${id}/items/${item.id}`).send({ wholesalePrice: "4" })).status).toBe(400);
    expect((await f.agent.post(`/api/grocery-lists/${id}/items`).send({ name: "X", price: "5", wholesalePrice: "4", wholesaleMinQty: 1 })).status).toBe(400);
  });

  it("foto devolve o atacado lido; a normalização descarta atacado sem sentido", async () => {
    definirProvedorIA(falso());
    const f = await familiaLogada(app);
    const r = await f.agent.post("/api/grocery-lists/read-photo").set("Content-Type", "image/jpeg").send(JPG);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toEqual({ name: "Leite Italac 1 L", price: "5.49", unit: "1 L", wholesalePrice: "4.99", wholesaleMinQty: "6" });

    expect(normalizarEtiqueta({ nome: "X", preco: "5,49", precoAtacado: "R$ 4,99", qtdMinAtacado: "6 un" })).toMatchObject({ precoAtacado: "4.99", qtdMinAtacado: "6" });
    expect(normalizarEtiqueta({ nome: "X", preco: "5", precoAtacado: "6", qtdMinAtacado: "6" })).toMatchObject({ precoAtacado: null, qtdMinAtacado: null }); // mais caro
    expect(normalizarEtiqueta({ nome: "X", preco: "5", precoAtacado: "4", qtdMinAtacado: null })).toMatchObject({ precoAtacado: null });
  });
});

describe("compras v2: plano Grátis x pagos", () => {
  it("Grátis: lista manual funciona; foto e cupom dão 403 e não gastam IA", async () => {
    definirProvedorIA(falso({ lerCupom: async () => ({ itens: [], total: null }) }));
    const f = await familiaLogada(app);
    await paraGratis(f.householdId);
    const nova = await f.agent.post("/api/grocery-lists").send({ budget: "100" });
    expect(nova.status).toBe(201);
    expect(nova.body.access).toEqual({ plan: "GRATIS", ai: false, canEdit: true });
    const id = nova.body.id;
    await f.agent.post(`/api/grocery-lists/${id}/items`).send({ name: "Arroz" });
    const r = await f.agent.post(`/api/grocery-lists/${id}/items`).send({ name: "Leite", price: "5.49", quantity: 6, wholesalePrice: "4.99", wholesaleMinQty: 6 });
    expect(r.body).toMatchObject({ total: "29.94", percent: 29 });

    const foto = await f.agent.post("/api/grocery-lists/read-photo").set("Content-Type", "image/jpeg").send(JPG);
    expect(foto.status).toBe(403);
    expect(foto.body).toMatchObject({ code: "LIMITE_PLANO", upgrade: true });
    expect(foto.body.error).toContain("planos pagos");

    const cupom = await f.agent.post(`/api/grocery-lists/${id}/receipt-check`).send({ files: [{ mime: "image/jpeg", data: JPG.toString("base64") }] });
    expect(cupom.status).toBe(403);
    expect(await prisma.aiUsage.count({ where: { householdId: f.householdId, month: mesAtual() } })).toBe(0);

    expect((await f.agent.post(`/api/grocery-lists/${id}/finish`).send({})).status).toBe(200);
  });

  it("Grátis: só quem criou (ou o dono do espaço) edita; os outros só veem", async () => {
    const f = await familiaLogada(app, "Robson Dono");
    const esposa = await entrarComo(f.householdId, "Paty Membro", "MEMBER");
    const filha = await entrarComo(f.householdId, "Luiza Membro", "MEMBER");
    await paraGratis(f.householdId);

    // Lista do dono: membro vê mas não mexe
    const doDono = (await f.agent.post("/api/grocery-lists").send({})).body.id;
    await f.agent.post(`/api/grocery-lists/${doDono}/items`).send({ name: "Pão" });
    const visto = await esposa.agent.get(`/api/grocery-lists/${doDono}`).set(esposa.h);
    expect(visto.status).toBe(200);
    expect(visto.body.access).toEqual({ plan: "GRATIS", ai: false, canEdit: false });
    const bloq = await esposa.agent.post(`/api/grocery-lists/${doDono}/items`).set(esposa.h).send({ name: "Bolo" });
    expect(bloq.status).toBe(403);
    expect(bloq.body.error).toContain("só quem criou");
    const item = visto.body.items[0].id;
    expect((await esposa.agent.patch(`/api/grocery-lists/${doDono}/items/${item}`).set(esposa.h).send({ price: "5" })).status).toBe(403);
    expect((await esposa.agent.patch(`/api/grocery-lists/${doDono}`).set(esposa.h).send({ budget: "50" })).status).toBe(403);
    expect((await esposa.agent.post(`/api/grocery-lists/${doDono}/finish`).set(esposa.h).send({})).status).toBe(403);
    expect((await esposa.agent.delete(`/api/grocery-lists/${doDono}`).set(esposa.h)).status).toBe(403);

    // Lista criada pela esposa: ela edita; a filha não; o dono do espaço sim
    const daEsposa = (await esposa.agent.post("/api/grocery-lists").set(esposa.h).send({})).body.id;
    expect((await esposa.agent.post(`/api/grocery-lists/${daEsposa}/items`).set(esposa.h).send({ name: "Café" })).status).toBe(201);
    expect((await filha.agent.post(`/api/grocery-lists/${daEsposa}/items`).set(filha.h).send({ name: "Bala" })).status).toBe(403);
    expect((await f.agent.post(`/api/grocery-lists/${daEsposa}/items`).send({ name: "Açúcar" })).status).toBe(201);

    // Plano pago: todos editam a mesma lista
    await prisma.household.update({ where: { id: f.householdId }, data: { plan: "FAMILIA", planEndsAt: new Date(Date.now() + 30 * DIA) } });
    const pago = await filha.agent.post(`/api/grocery-lists/${doDono}/items`).set(filha.h).send({ name: "Bala" });
    expect(pago.status).toBe(201);
    expect(pago.body.access).toEqual({ plan: "FAMILIA", ai: true, canEdit: true });
  });

  it("teste de 15 dias conta como pago", async () => {
    const f = await familiaLogada(app);
    const r = await f.agent.post("/api/grocery-lists").send({});
    expect(r.body.access).toEqual({ plan: "FAMILIA", ai: true, canEdit: true });
  });
});

describe("compras v2: conferência do cupom", () => {
  async function listaComPrecos() {
    const f = await familiaLogada(app);
    const id = (await f.agent.post("/api/grocery-lists").send({})).body.id as string;
    const add = (b: Record<string, unknown>) => f.agent.post(`/api/grocery-lists/${id}/items`).send(b);
    await add({ name: "Arroz Tio João 5 kg", price: "27.90", quantity: 1 });
    await add({ name: "Leite Italac", price: "5.49", quantity: 6, wholesalePrice: "4.99", wholesaleMinQty: 6 }); // 29.94
    await add({ name: "Café Pilão", price: "19.90", quantity: 2 }); // 39.80
    await add({ name: "Sabão em pó", price: "15.00", quantity: 1 });
    await add({ name: "Banana" }); // a comprar: não entra na conferência
    const l = (await f.agent.get(`/api/grocery-lists/${id}`)).body;
    const ids = Object.fromEntries(l.items.map((i: { name: string; id: string }) => [i.name, i.id]));
    return { f, id, ids, total: l.total as string };
  }

  it("mostra preço diferente, fora da lista, não cobrado, quantidade e diferença do total; guarda só o resumo", async () => {
    const { f, id, ids, total } = await listaComPrecos();
    expect(total).toBe("112.64");
    let recebido: { qtd: number; mimes: string[]; lista: { id: string; nome: string }[] } | null = null;
    definirProvedorIA(
      falso({
        lerCupom: async (arquivos, lista) => {
          recebido = { qtd: arquivos.length, mimes: arquivos.map((a) => a.mime), lista };
          const cupom: DadosCupom = {
            itens: [
              { nome: "ARROZ T JOAO 5KG", quantidade: "1", precoUnitario: "29.90", total: "29.90", itemId: ids["Arroz Tio João 5 kg"] }, // preço diferente
              { nome: "LEITE UHT ITALAC", quantidade: "6", precoUnitario: "4.99", total: "29.94", itemId: null }, // casa pelo nome
              { nome: "CAFE PILAO 500G", quantidade: "3", precoUnitario: "19.90", total: "59.70", itemId: ids["Café Pilão"] }, // quantidade
              { nome: "CHOCOLATE LACTA", quantidade: "1", precoUnitario: "8.50", total: "8.50", itemId: null }, // fora da lista
            ],
            total: "128.04",
          };
          return cupom;
        },
      }),
    );
    const r = await f.agent.post(`/api/grocery-lists/${id}/receipt-check`).send({
      files: [
        { mime: "image/jpeg", data: JPG.toString("base64") },
        { mime: "image/jpeg", data: JPG.toString("base64") },
      ],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(recebido!.qtd).toBe(2);
    expect(recebido!.lista).toHaveLength(4); // sem a banana (a comprar)

    const c = r.body.receiptCheck;
    expect(c).toMatchObject({ receiptTotal: "128.04", listTotal: "112.64", difference: "15.40", ok: false, itemsRead: 4, matched: 3 });
    const por = (k: string) => c.differences.filter((x: { kind: string }) => x.kind === k);
    expect(por("preco")).toEqual([expect.objectContaining({ name: "Arroz Tio João 5 kg", expected: "27.90", charged: "29.90", difference: "2.00" })]);
    expect(por("quantidade")).toEqual([expect.objectContaining({ name: "Café Pilão", expectedQty: "2", chargedQty: "3", difference: "19.90" })]);
    expect(por("fora_da_lista")).toEqual([expect.objectContaining({ name: "CHOCOLATE LACTA", charged: "8.50" })]);
    expect(por("nao_cobrado")).toEqual([expect.objectContaining({ name: "Sabão em pó", expected: "15.00", difference: "-15.00" })]);
    expect(r.body.receiptCheckedAt).toBeTruthy();

    // Conta 1 mensagem de IA; nenhum arquivo guardado
    const uso = await prisma.aiUsage.findUnique({ where: { householdId_month: { householdId: f.householdId, month: mesAtual() } } });
    expect(uso?.count).toBe(1);
    const salvo = await prisma.groceryList.findUniqueOrThrow({ where: { id } });
    expect(JSON.stringify(salvo.receiptCheck)).not.toContain(JPG.toString("base64"));

    // O resumo aparece para quem abre a lista, e pode ser apagado
    expect((await f.agent.get(`/api/grocery-lists/${id}`)).body.receiptCheck.difference).toBe("15.40");
    const apagado = await f.agent.delete(`/api/grocery-lists/${id}/receipt-check`);
    expect(apagado.status).toBe(200);
    expect(apagado.body.receiptCheck).toBeNull();
  });

  it("itens fora da lista: adicionar atualiza o total; 'Não comprei' marca para contestar", async () => {
    const { f, id } = await listaComPrecos();
    definirProvedorIA(
      falso({
        lerCupom: async () => ({
          itens: [
            { nome: "SACOLA PLASTICA", quantidade: "2", precoUnitario: "0.25", total: "0.50", itemId: null },
            { nome: "CHOCOLATE LACTA", quantidade: "1", precoUnitario: "8.50", total: "8.50", itemId: null },
            { nome: "QUEIJO MUSSARELA", quantidade: "0.347", precoUnitario: "39.90", total: "13.85", itemId: null },
          ],
          total: "22.85",
        }),
      }),
    );
    const r = await f.agent.post(`/api/grocery-lists/${id}/receipt-check`).send({ files: [{ mime: "image/jpeg", data: JPG.toString("base64") }] });
    expect(r.status).toBe(200);
    const fora = r.body.receiptCheck.differences.map((d: { kind: string }, i: number) => (d.kind === "fora_da_lista" ? i : -1)).filter((i: number) => i >= 0);
    expect(fora).toHaveLength(3);
    const idx = (nome: string) => r.body.receiptCheck.differences.findIndex((d: { name: string }) => d.name === nome);

    // Não comprei → marcado; desfazer volta
    let a = await f.agent.post(`/api/grocery-lists/${id}/receipt-check/items`).send({ indexes: [idx("CHOCOLATE LACTA")], action: "contest" });
    expect(a.status).toBe(200);
    expect(a.body.receiptCheck.differences.find((d: { name: string }) => d.name === "CHOCOLATE LACTA").contested).toBe(true);

    // Adicionar sacola e queijo: viram itens no carrinho e o total da lista e a diferença mudam
    a = await f.agent.post(`/api/grocery-lists/${id}/receipt-check/items`).send({ indexes: [idx("SACOLA PLASTICA"), idx("QUEIJO MUSSARELA")], action: "add" });
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    const sacola = a.body.items.find((i: { name: string }) => i.name === "SACOLA PLASTICA");
    expect(sacola).toMatchObject({ price: "0.25", quantity: "2", checked: true, total: "0.50" });
    const queijo = a.body.items.find((i: { name: string }) => i.name === "QUEIJO MUSSARELA");
    expect(queijo).toMatchObject({ price: "39.91", quantity: "0.347", total: "13.85" }); // peso: preço por kg fecha o total no centavo
    expect(a.body.total).toBe("126.99");
    expect(a.body.receiptCheck.listTotal).toBe("126.99");
    expect(a.body.receiptCheck.differences.some((d: { name: string }) => d.name === "SACOLA PLASTICA")).toBe(false);
    expect(a.body.receiptCheck.differences.find((d: { name: string }) => d.name === "CHOCOLATE LACTA").contested).toBe(true);

    // Índice que não é "fora da lista" → 400; sem conferência → 400
    const naoCobrado = a.body.receiptCheck.differences.findIndex((d: { kind: string }) => d.kind === "nao_cobrado");
    expect((await f.agent.post(`/api/grocery-lists/${id}/receipt-check/items`).send({ indexes: [naoCobrado], action: "add" })).status).toBe(400);
    await f.agent.delete(`/api/grocery-lists/${id}/receipt-check`);
    expect((await f.agent.post(`/api/grocery-lists/${id}/receipt-check/items`).send({ indexes: [0], action: "add" })).status).toBe(400);
  });

  it("diferença sem item: explica e ajusta para o valor pago (entra no total e na despesa)", async () => {
    const { f, id, ids } = await listaComPrecos();
    definirProvedorIA(
      falso({
        lerCupom: async () => ({
          itens: [
            { nome: "ARROZ", quantidade: "1", precoUnitario: "27.90", total: "27.90", itemId: ids["Arroz Tio João 5 kg"] },
            { nome: "LEITE", quantidade: "6", precoUnitario: "4.99", total: "29.94", itemId: ids["Leite Italac"] },
            { nome: "CAFE", quantidade: "2", precoUnitario: "19.90", total: "39.80", itemId: ids["Café Pilão"] },
            { nome: "SABAO", quantidade: "1", precoUnitario: "15.00", total: "15.00", itemId: ids["Sabão em pó"] },
          ],
          total: "112.98", // 0,34 a mais que a soma dos itens
        }),
      }),
    );
    const r = await f.agent.post(`/api/grocery-lists/${id}/receipt-check`).send({ files: [{ mime: "image/jpeg", data: JPG.toString("base64") }] });
    expect(r.body.receiptCheck).toMatchObject({ difference: "0.34", unexplained: "0.34", unexplainedHint: "leitura", itemsSum: "112.64", ok: false, differences: [] });

    const a = await f.agent.post(`/api/grocery-lists/${id}/receipt-check/adjust`).send({ apply: true });
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    expect(a.body.total).toBe("112.98");
    expect(a.body.receiptCheck).toMatchObject({ adjustment: "0.34", difference: "0.00", unexplained: "0.00", ok: true });

    const d = await f.agent.post(`/api/grocery-lists/${id}/receipt-check/adjust`).send({ apply: false });
    expect(d.body.total).toBe("112.64");
    expect(d.body.receiptCheck.adjustment).toBeUndefined();

    await f.agent.post(`/api/grocery-lists/${id}/receipt-check/adjust`).send({ apply: true });
    const conta = await prisma.financialAccount.findFirstOrThrow({ where: { householdId: f.householdId, type: { not: "CREDIT_CARD" } } });
    const fim = await f.agent.post(`/api/grocery-lists/${id}/finish`).send({ expense: { accountId: conta.id, date: "2026-12-31" } });
    expect(fim.status, JSON.stringify(fim.body)).toBeLessThan(300);
    const t = await prisma.transaction.findUniqueOrThrow({ where: { id: fim.body.transactionId } });
    expect(t.amount.toFixed(2)).toBe("112.98");
  });

  it("cupom que bate: ok; funciona também em lista finalizada e com 1 vídeo", async () => {
    const { f, id, ids } = await listaComPrecos();
    await f.agent.delete(`/api/grocery-lists/${id}/items/${ids["Sabão em pó"]}`);
    await f.agent.post(`/api/grocery-lists/${id}/finish`).send({});
    definirProvedorIA(
      falso({
        lerCupom: async (arquivos) => {
          expect(arquivos[0].mime).toBe("video/mp4");
          return {
            itens: [
              { nome: "ARROZ", quantidade: "1", precoUnitario: "27.90", total: "27.90", itemId: ids["Arroz Tio João 5 kg"] },
              { nome: "LEITE", quantidade: "6", precoUnitario: "4.99", total: "29.94", itemId: ids["Leite Italac"] },
              { nome: "CAFE", quantidade: "1", precoUnitario: "19.90", total: "19.90", itemId: ids["Café Pilão"] },
              { nome: "CAFE", quantidade: "1", precoUnitario: "19.90", total: "19.90", itemId: ids["Café Pilão"] }, // linhas separadas somam
            ],
            total: "97.64",
          };
        },
      }),
    );
    const r = await f.agent.post(`/api/grocery-lists/${id}/receipt-check`).send({ files: [{ mime: "video/mp4", data: JPG.toString("base64") }] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.receiptCheck).toMatchObject({ ok: true, difference: "0.00", differences: [] });
  });

  it("valida arquivos, IA falhou (502), cupom ilegível (422), leitor não confere", async () => {
    const { f, id } = await listaComPrecos();
    const leitor = await entrarComo(f.householdId, "Leitor", "VIEWER");
    const um = { mime: "image/jpeg", data: JPG.toString("base64") };
    definirProvedorIA(falso({ lerCupom: async () => ({ itens: [], total: null }) }));

    expect((await f.agent.post(`/api/grocery-lists/${id}/receipt-check`).send({ files: [] })).status).toBe(400);
    expect((await f.agent.post(`/api/grocery-lists/${id}/receipt-check`).send({ files: Array(9).fill(um) })).status).toBe(400);
    expect((await f.agent.post(`/api/grocery-lists/${id}/receipt-check`).send({ files: [{ mime: "application/pdf", data: "AAAA" }] })).status).toBe(400);
    expect((await f.agent.post(`/api/grocery-lists/${id}/receipt-check`).send({ files: [um, { mime: "video/mp4", data: "AAAA" }] })).status).toBe(400);
    expect((await leitor.agent.post(`/api/grocery-lists/${id}/receipt-check`).set(leitor.h).send({ files: [um] })).status).toBe(403);
    expect((await f.agent.post(`/api/grocery-lists/nao-existe/receipt-check`).send({ files: [um] })).status).toBe(404);

    expect((await f.agent.post(`/api/grocery-lists/${id}/receipt-check`).send({ files: [um] })).status).toBe(422);
    definirProvedorIA(falso({ lerCupom: async () => { throw new Error("quebrou"); } }));
    expect((await f.agent.post(`/api/grocery-lists/${id}/receipt-check`).send({ files: [um] })).status).toBe(502);
    definirProvedorIA(falso());
    expect((await f.agent.post(`/api/grocery-lists/${id}/receipt-check`).send({ files: [um] })).status).toBe(503);
  });

  it("comparação pura e normalização do cupom", () => {
    const lista = [{ id: "a", name: "Feijão Camil 1 kg", quantity: d(2), total: d("17.58") }];
    const r = compararCupom(lista, { itens: [{ nome: "FEIJAO CAMIL 1KG", quantidade: "2", precoUnitario: "8.79", total: "17.58", itemId: null }], total: null });
    expect(r).toMatchObject({ ok: true, receiptTotal: "17.58", matched: 1 });
    const n = normalizarCupom({ itens: [{ nome: " X ", quantidade: "1,5", total: "R$ 3,00", itemId: "zzz" }, { nome: "", total: "1" }], total: "3,00" }, new Set(["a"]));
    expect(n).toEqual({ itens: [{ nome: "X", quantidade: "1.5", precoUnitario: null, total: "3.00", itemId: null }], total: "3.00" });
  });
});
