import { describe, it, expect } from "vitest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { mesAtual, somarMeses } from "../src/lib/money.js";
import { nomeDoMes } from "../src/services/projetosCompra.js";
import { familiaLogada, ORIGIN } from "./helpers.js";

// ─────────────────────────────────────────────
// Projetos de compra: API, plano com dados reais, permissões e limite do plano
// ─────────────────────────────────────────────

const app = createApp();
type Familia = Awaited<ReturnType<typeof familiaLogada>>;

const DIA = 86_400_000;
const paraGratis = (householdId: string) => prisma.household.update({ where: { id: householdId }, data: { trialEndsAt: new Date(Date.now() - DIA), plan: "GRATIS", planEndsAt: null } });

const hoje = mesAtual();
const prox = (i: number) => somarMeses(hoje, 1 + i);
const dia15 = (mes: string) => new Date(`${mes}-15T12:00:00.000Z`);

type Extra = Partial<{ status: "PENDING" | "CONFIRMED"; invoiceMonth: string; installmentTotal: number; installmentNumber: number; ignoreInTotals: boolean; isAdjustment: boolean; recurrence: "INSTALLMENT" | "REPEAT" | "FIXED" }>;
const lancar = (f: Familia, type: "INCOME" | "EXPENSE" | "TRANSFER", amount: string, mes: string, extra: Extra = {}) =>
  prisma.transaction.create({ data: { householdId: f.householdId, accountId: f.carteiraId, type, amount, description: "x", date: dia15(mes), ...extra } });

// 3 meses completos: receitas 5.000 e despesas 4.000 (folga 1.000), mais coisas que NÃO entram
async function historicoPadrao(f: Familia) {
  for (const i of [1, 2, 3]) {
    const m = somarMeses(hoje, -i);
    await lancar(f, "INCOME", "5000", m);
    await lancar(f, "EXPENSE", "4000", m);
    await lancar(f, "EXPENSE", "999", m, { ignoreInTotals: true });
    await lancar(f, "EXPENSE", "777", m, { isAdjustment: true });
    await lancar(f, "TRANSFER", "555", m);
    // Parcela de compra parcelada no cartão: sai do histórico (as futuras entram mês a mês)
    await lancar(f, "EXPENSE", "300", m, { invoiceMonth: m, installmentTotal: 6, installmentNumber: 1 });
  }
}

const projeto = (over: Record<string, unknown> = {}) => ({ name: "Geladeira", estimatedAmount: "1200", ...over });

describe("projetos de compra: CRUD e prioridade", () => {
  it("cria com itens (total = soma), valida, edita, reordena e muda a situação sem criar lançamento", async () => {
    const f = await familiaLogada(app);
    const semValor = await f.agent.post("/api/purchase-projects").send({ name: "Nada" });
    expect(semValor.status).toBe(400);
    expect(semValor.body.detalhes.estimatedAmount[0]).toContain("Adicione itens");
    expect((await f.agent.post("/api/purchase-projects").send(projeto({ payment: "INSTALLMENTS", installments: 25 }))).status).toBe(400);

    const a = await f.agent.post("/api/purchase-projects").send({
      name: "Quarto da Luiza",
      urgent: true,
      payment: "INSTALLMENTS",
      installments: 4,
      items: [
        { name: "Cama", quantity: 1, unitPrice: "900" },
        { name: "Cortina", quantity: 2, unitPrice: "150.25" },
      ],
    });
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    expect(a.body).toMatchObject({ total: "1200.50", installments: 4, urgent: true, status: "PLANNED", estimatedAmount: null, position: 0 });
    expect(a.body.items[1]).toMatchObject({ name: "Cortina", quantity: 2, total: "300.50" });

    const b = await f.agent.post("/api/purchase-projects").send(projeto({ name: "TV" }));
    expect(b.body).toMatchObject({ total: "1200.00", payment: "CASH", installments: 1, position: 1 });

    // Editar troca os itens; à vista ignora o nº de parcelas
    const e = await f.agent.put(`/api/purchase-projects/${a.body.id}`).send({ name: "Quarto", payment: "CASH", installments: 6, items: [{ name: "Cama", unitPrice: "1000" }] });
    expect(e.body).toMatchObject({ name: "Quarto", total: "1000.00", installments: 1 });
    expect(e.body.items).toHaveLength(1);

    // Reordenar: precisa de todos os planejados
    expect((await f.agent.post("/api/purchase-projects/reorder").send({ ids: [b.body.id] })).status).toBe(400);
    const r = await f.agent.post("/api/purchase-projects/reorder").send({ ids: [b.body.id, a.body.id] });
    expect(r.status).toBe(200);
    expect(r.body.projects.map((p: { name: string }) => p.name)).toEqual(["TV", "Quarto"]);

    const antes = await prisma.transaction.count({ where: { householdId: f.householdId } });
    const c = await f.agent.post(`/api/purchase-projects/${b.body.id}/status`).send({ status: "PURCHASED" });
    expect(c.body.status).toBe("PURCHASED");
    expect(c.body.purchasedAt).not.toBeNull();
    expect(await prisma.transaction.count({ where: { householdId: f.householdId } })).toBe(antes);
    await f.agent.post(`/api/purchase-projects/${a.body.id}/status`).send({ status: "ARCHIVED" });

    const lista = await f.agent.get("/api/purchase-projects");
    expect(lista.body.counts).toEqual({ PLANNED: 0, PURCHASED: 1, ARCHIVED: 1 });
    expect((await f.agent.get("/api/purchase-projects?status=PURCHASED")).body.projects).toHaveLength(1);
    expect((await f.agent.delete(`/api/purchase-projects/${a.body.id}`)).status).toBe(204);
    expect((await f.agent.get(`/api/purchase-projects/${a.body.id}`)).status).toBe(404);
  });
});

describe("projetos de compra: plano com os lançamentos do espaço", () => {
  it("folga base sem parcelas, ignorados, ajustes e transferências; parcelas futuras e agendadas empurram o mês", async () => {
    const f = await familiaLogada(app);
    await historicoPadrao(f);
    // Parcelas de cartão já lançadas nos 2 primeiros meses do plano (200 cada)
    await lancar(f, "EXPENSE", "200", prox(0), { invoiceMonth: prox(0), installmentTotal: 6, installmentNumber: 2 });
    await lancar(f, "EXPENSE", "200", prox(1), { invoiceMonth: prox(1), installmentTotal: 6, installmentNumber: 3 });
    // Despesa agendada no 1º mês (150) e uma fixa mensal que já está na média (não conta de novo)
    await lancar(f, "EXPENSE", "150", prox(0), { status: "PENDING" });
    await lancar(f, "EXPENSE", "1000", prox(0), { status: "PENDING", recurrence: "FIXED" });

    await f.agent.post("/api/purchase-projects").send(projeto({ name: "Geladeira", payment: "INSTALLMENTS", installments: 4 }));
    await f.agent.post("/api/purchase-projects").send(projeto({ name: "TV", estimatedAmount: "1400" }));

    const r = await f.agent.get("/api/purchase-projects/plan");
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ historyMonths: 3, baseSlack: "1000.00", averageIncome: "5000.00", averageExpense: "4000.00", warning: null, firstMonth: prox(0) });
    expect(r.body.settings).toEqual({ ceilingPercent: 30, emergencyGoal: null });
    expect(r.body.months[0]).toMatchObject({ month: prox(0), installments: "200.00", pending: "150.00", slack: "650.00" });
    expect(r.body.months[1]).toMatchObject({ installments: "200.00", pending: "0.00", slack: "800.00" });

    // Geladeira 4x de 300: precisa da folga ≥ 1.000 → só a partir do 3º mês
    const [geladeira, tv] = r.body.suggestions;
    expect(geladeira).toMatchObject({ fits: true, month: prox(2), installmentAmount: "300.00", installments: 4 });
    expect(geladeira.reason).toContain(`Em ${nomeDoMes(prox(0))} a folga fica apertada por causa de parcelas já lançadas`);
    // TV à vista 1.400: 650 + 800 = 1.450 → fecha no 2º mês
    expect(tv).toMatchObject({ fits: true, month: prox(1), savePerMonth: "700.00" });
  });

  it("reserva de emergência escolhida nas configurações desconta o aporte", async () => {
    const f = await familiaLogada(app);
    await historicoPadrao(f);
    const g = await f.agent.post("/api/goals").send({ name: "Reserva", targetAmount: "2400", color: "#464fa3", icon: "piggy" });
    expect(g.status).toBe(201);
    expect((await f.agent.put("/api/purchase-projects/settings").send({ ceilingPercent: 101 })).status).toBe(400);
    const s = await f.agent.put("/api/purchase-projects/settings").send({ ceilingPercent: 40, emergencyGoalId: g.body.id });
    expect(s.body).toEqual({ ceilingPercent: 40, emergencyGoal: { id: g.body.id, name: "Reserva", status: "ACTIVE" } });

    await f.agent.post("/api/purchase-projects").send(projeto({ name: "Sofá", estimatedAmount: "1600" }));
    const r = await f.agent.get("/api/purchase-projects/plan");
    // Sem prazo: 2.400 / 12 = 200 por mês
    expect(r.body.reserve).toEqual({ name: "Reserva", monthly: "200.00", remaining: "2400.00" });
    expect(r.body.ceilingPercent).toBe(40);
    expect(r.body.months[0]).toMatchObject({ reserve: "200.00", slack: "800.00" });
    expect(r.body.suggestions[0]).toMatchObject({ month: prox(1), savePerMonth: "800.00" });

    // Objetivo de outro espaço não pode
    const outro = await familiaLogada(app);
    expect((await outro.agent.put("/api/purchase-projects/settings").send({ ceilingPercent: 30, emergencyGoalId: g.body.id })).status).toBe(400);
  });

  it("folga negativa ou sem histórico: aviso em vez de datas", async () => {
    const f = await familiaLogada(app);
    await f.agent.post("/api/purchase-projects").send(projeto());
    let r = await f.agent.get("/api/purchase-projects/plan");
    expect(r.body).toMatchObject({ historyMonths: 0, baseSlack: null, suggestions: [] });
    expect(r.body.warning).toContain("Ainda não há um mês completo");

    await lancar(f, "INCOME", "2000", somarMeses(hoje, -1));
    await lancar(f, "EXPENSE", "2500", somarMeses(hoje, -1));
    r = await f.agent.get("/api/purchase-projects/plan");
    expect(r.body).toMatchObject({ historyMonths: 1, baseSlack: "-500.00", suggestions: [] });
    expect(r.body.warning).toContain("despesas");
  });
});

describe("projetos de compra: plano e permissões", () => {
  it("Grátis: até 2 projetos ativos; comprados/arquivados liberam a vaga; medidor em /api/plano", async () => {
    const f = await familiaLogada(app);
    await paraGratis(f.householdId);
    const p1 = await f.agent.post("/api/purchase-projects").send(projeto({ name: "A" }));
    await f.agent.post("/api/purchase-projects").send(projeto({ name: "B" }));
    const p3 = await f.agent.post("/api/purchase-projects").send(projeto({ name: "C" }));
    expect(p3.status).toBe(403);
    expect(p3.body).toMatchObject({ code: "LIMITE_PLANO", upgrade: true });
    expect(p3.body.error).toContain("plano Grátis permite até 2 projetos de compra ativos");

    let plano = await f.agent.get("/api/plano");
    expect(plano.body.usage.purchaseProjects).toEqual({ used: 2, limit: 2 });

    await f.agent.post(`/api/purchase-projects/${p1.body.id}/status`).send({ status: "PURCHASED" });
    expect((await f.agent.post("/api/purchase-projects").send(projeto({ name: "C" }))).status).toBe(201);
    // Voltar a planejar com as vagas ocupadas não passa
    expect((await f.agent.post(`/api/purchase-projects/${p1.body.id}/status`).send({ status: "PLANNED" })).status).toBe(403);

    // Família: ilimitado
    await prisma.household.update({ where: { id: f.householdId }, data: { plan: "FAMILIA", planEndsAt: new Date(Date.now() + 30 * DIA) } });
    expect((await f.agent.post("/api/purchase-projects").send(projeto({ name: "D" }))).status).toBe(201);
    plano = await f.agent.get("/api/plano");
    expect(plano.body.usage.purchaseProjects).toEqual({ used: 3, limit: null });
  });

  it("cada espaço vê só os seus; VIEWER lê mas não escreve", async () => {
    const dono = await familiaLogada(app, "Robson Martins");
    const outro = await familiaLogada(app, "Bruno Costa");
    const p = (await dono.agent.post("/api/purchase-projects").send(projeto())).body;

    expect((await outro.agent.get(`/api/purchase-projects/${p.id}`)).status).toBe(404);
    expect((await outro.agent.put(`/api/purchase-projects/${p.id}`).send(projeto())).status).toBe(404);
    expect((await outro.agent.post(`/api/purchase-projects/${p.id}/status`).send({ status: "ARCHIVED" })).status).toBe(404);
    expect((await outro.agent.get("/api/purchase-projects")).body.projects).toHaveLength(0);

    const leitor = await familiaLogada(app, "Leitor");
    const conv = await dono.agent.post("/api/family/invites").set("Origin", ORIGIN).send({ role: "VIEWER" });
    const token = conv.body.url.split("/convite/")[1];
    expect((await leitor.agent.post(`/api/invites/${token}/accept`)).status).toBe(200);
    await leitor.agent.post(`/api/households/${dono.householdId}/activate`);

    expect((await leitor.agent.get("/api/purchase-projects")).body.projects).toHaveLength(1);
    expect((await leitor.agent.get("/api/purchase-projects/plan")).status).toBe(200);
    expect((await leitor.agent.get("/api/purchase-projects/settings")).status).toBe(200);
    expect((await leitor.agent.post("/api/purchase-projects").send(projeto())).status).toBe(403);
    expect((await leitor.agent.put(`/api/purchase-projects/${p.id}`).send(projeto())).status).toBe(403);
    expect((await leitor.agent.post(`/api/purchase-projects/${p.id}/status`).send({ status: "PURCHASED" })).status).toBe(403);
    expect((await leitor.agent.post("/api/purchase-projects/reorder").send({ ids: [p.id] })).status).toBe(403);
    expect((await leitor.agent.put("/api/purchase-projects/settings").send({ ceilingPercent: 50 })).status).toBe(403);
    expect((await leitor.agent.delete(`/api/purchase-projects/${p.id}`)).status).toBe(403);
  });
});
