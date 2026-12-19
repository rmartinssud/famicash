import { describe, it, expect } from "vitest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { mesAtual, somarMeses } from "../src/lib/money.js";
import { familiaLogada, ORIGIN } from "./helpers.js";

// ─────────────────────────────────────────────
// Planejamento do mês e do trimestre: sugestão, automáticas, reserva, previsto × realizado,
// limites do plano, permissões e integração com os Projetos de compra
// ─────────────────────────────────────────────

const app = createApp();
type Familia = Awaited<ReturnType<typeof familiaLogada>>;

const DIA = 86_400_000;
const paraGratis = (householdId: string) => prisma.household.update({ where: { id: householdId }, data: { trialEndsAt: new Date(Date.now() - DIA), plan: "GRATIS", planEndsAt: null } });

const hoje = mesAtual();
const prox = (i: number) => somarMeses(hoje, 1 + i);
const dia15 = (mes: string) => new Date(`${mes}-15T12:00:00.000Z`);

type Extra = Partial<{
  categoryId: string;
  status: "PENDING" | "CONFIRMED";
  invoiceMonth: string;
  installmentTotal: number;
  installmentNumber: number;
  ignoreInTotals: boolean;
  isAdjustment: boolean;
  recurrence: "INSTALLMENT" | "REPEAT" | "FIXED";
}>;
const lancar = (f: Familia, type: "INCOME" | "EXPENSE" | "TRANSFER", amount: string, mes: string, extra: Extra = {}) =>
  prisma.transaction.create({ data: { householdId: f.householdId, accountId: f.carteiraId, type, amount, description: "x", date: dia15(mes), ...extra } });

const objetivo = (f: Familia, name: string, targetAmount: string, targetDate: string | null = null) =>
  prisma.goal.create({ data: { householdId: f.householdId, name, color: "#22c55e", icon: "piggy", targetAmount, targetDate } });

type Linha = { month: string; kind: string; categoryId?: string | null; goalId?: string | null; amount: string };
type Secao = { planned: string; realized: string | null; lines: { name: string; planned: string; realized: string | null; percent: number | null; unplanned: boolean }[] };
const linha = (s: Secao, nome: string) => s.lines.find((l) => l.name === nome);

describe("planejamento: sugestão, automáticas e reserva", () => {
  it("gera pela média dos 3 meses (regras do resumo), usa agendados e metas de orçamento, parcelas automáticas e reserva", async () => {
    const f = await familiaLogada(app);
    const sal = f.categoria("Salário");
    const mercado = f.categoria("Mercado");
    const moradia = f.categoria("Moradia");
    const lazer = f.categoria("Lazer");

    // Histórico: salário 5.000, aluguel fixo 1.500, mercado 900 em média; o resto não entra
    const mercadoPorMes = ["900", "1200", "600"];
    for (const i of [1, 2, 3]) {
      const m = somarMeses(hoje, -i);
      await lancar(f, "INCOME", "5000", m, { categoryId: sal });
      await lancar(f, "EXPENSE", "1500", m, { categoryId: moradia, recurrence: "FIXED" });
      await lancar(f, "EXPENSE", mercadoPorMes[i - 1], m, { categoryId: mercado });
      await lancar(f, "EXPENSE", "999", m, { categoryId: mercado, ignoreInTotals: true });
      await lancar(f, "EXPENSE", "777", m, { categoryId: mercado, isAdjustment: true });
      await lancar(f, "TRANSFER", "555", m);
      await lancar(f, "EXPENSE", "300", m, { categoryId: mercado, invoiceMonth: m, installmentTotal: 6, installmentNumber: 1 });
      await lancar(f, "EXPENSE", "80", m, { categoryId: mercado, status: "PENDING" });
    }
    // No mês do plano: aluguel novo já agendado, parcela de cartão e uma conta avulsa agendada
    await lancar(f, "EXPENSE", "1600", prox(0), { categoryId: moradia, recurrence: "FIXED", status: "PENDING" });
    await lancar(f, "EXPENSE", "200", prox(0), { categoryId: mercado, invoiceMonth: prox(0), installmentTotal: 3, installmentNumber: 2 });
    await lancar(f, "EXPENSE", "100", prox(0), { categoryId: lazer, status: "PENDING" });
    // Orçamento mensal de Lazer com meta fixa de 250
    await prisma.budget.create({
      data: {
        householdId: f.householdId,
        kind: "EXPENSE",
        name: "Lazer",
        color: "#ec4899",
        icon: "smile",
        startMonth: hoje,
        categories: { create: { categoryId: lazer } },
        goals: { create: { fromMonth: hoje, amount: "250" } },
      },
    });
    // Reserva de emergência (sem data): 1.200 em 12 meses = 100/mês; vem das configurações dos Projetos de compra
    const reserva = await objetivo(f, "Reserva", "1200");
    await f.agent.put("/api/purchase-projects/settings").send({ ceilingPercent: 30, emergencyGoalId: reserva.id });

    const r = await f.agent.post("/api/period-plans").send({ period: "MONTHLY", startMonth: prox(0), suggest: true });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ status: "DRAFT", period: "MONTHLY", monthList: [prox(0)], reserveGoalId: reserva.id });
    const m = r.body.months[0];
    expect(m.state).toBe("FUTURE");
    expect(m.income.planned).toBe("5000.00");
    expect(linha(m.income, "Salário")!.realized).toBeNull();
    expect(m.fixed.planned).toBe("1600.00"); // o agendado manda
    expect(linha(m.variable, "Mercado")!.planned).toBe("900.00");
    expect(linha(m.variable, "Lazer")!.planned).toBe("250.00"); // meta do orçamento
    expect(m.variable.planned).toBe("1150.00");
    expect(m.committed).toMatchObject({ installments: "200.00", pending: "100.00", planned: "300.00", realized: null });
    expect(m.reserve).toMatchObject({ planned: "100.00", realized: null });
    expect(m.reserve.goal).toMatchObject({ name: "Reserva", remaining: "1200.00" });
    expect(m.goals.planned).toBe("0.00");
    expect(m.projects.items).toEqual([]);
    expect(m.slack).toMatchObject({ planned: "1850.00", negative: false, realized: null });

    // Reserva obrigatória: sem a linha, recusa
    const semReserva = await f.agent.put(`/api/period-plans/${r.body.id}`).send({ lines: [{ month: prox(0), kind: "INCOME", categoryId: sal, amount: "5000" }] });
    expect(semReserva.status).toBe(400);
    expect(semReserva.body.detalhes.lines[0]).toContain("reserva de emergência é obrigatória");
    // Categoria do tipo errado e mês fora do período
    expect((await f.agent.put(`/api/period-plans/${r.body.id}`).send({ lines: [{ month: prox(0), kind: "INCOME", categoryId: mercado, amount: "1" }, { month: prox(0), kind: "RESERVE", amount: "0" }] })).status).toBe(400);
    expect((await f.agent.put(`/api/period-plans/${r.body.id}`).send({ lines: [{ month: prox(1), kind: "RESERVE", amount: "0" }, { month: prox(0), kind: "RESERVE", amount: "0" }] })).status).toBe(400);

    // Folga negativa: ajusta o mercado para 5.000 e a reserva para 0
    const novas: Linha[] = [
      { month: prox(0), kind: "INCOME", categoryId: sal, amount: "5000" },
      { month: prox(0), kind: "VARIABLE", categoryId: mercado, amount: "5000" },
      { month: prox(0), kind: "RESERVE", amount: "0" },
    ];
    const neg = await f.agent.put(`/api/period-plans/${r.body.id}`).send({ lines: novas });
    expect(neg.status, JSON.stringify(neg.body)).toBe(200);
    expect(neg.body.months[0].slack).toMatchObject({ planned: "-300.00", negative: true });
    expect(neg.body.months[0].reserve.planned).toBe("0.00");

    // Gerar de novo refaz tudo
    const de = await f.agent.post(`/api/period-plans/${r.body.id}/suggest`);
    expect(de.body.months[0].slack.planned).toBe("1850.00");
  });

  it("sem histórico: só a reserva (0) em cada mês; trimestral tem 3 meses lado a lado", async () => {
    const f = await familiaLogada(app);
    const r = await f.agent.post("/api/period-plans").send({ period: "QUARTERLY", startMonth: hoje, suggest: true });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.months.map((m: { month: string }) => m.month)).toEqual([hoje, somarMeses(hoje, 1), somarMeses(hoje, 2)]);
    for (const m of r.body.months) expect(m.reserve.planned).toBe("0.00");
    expect(r.body.months[0].state).toBe("CURRENT");
    // Mês no passado ou longe demais
    expect((await f.agent.post("/api/period-plans").send({ startMonth: somarMeses(hoje, -1) })).status).toBe(400);
    expect((await f.agent.post("/api/period-plans").send({ startMonth: somarMeses(hoje, 13) })).status).toBe(400);
  });
});

describe("planejamento: previsto × realizado", () => {
  it("mostra o realizado por categoria (com o que não estava no plano), aportes e a folga real", async () => {
    const f = await familiaLogada(app);
    const sal = f.categoria("Salário");
    const mercado = f.categoria("Mercado");
    const reserva = await objetivo(f, "Reserva", "10000");
    const viagem = await objetivo(f, "Viagem", "3000", `${somarMeses(hoje, 6)}-01`);

    const p = (await f.agent.post("/api/period-plans").send({ period: "MONTHLY", startMonth: hoje })).body;
    const r = await f.agent.put(`/api/period-plans/${p.id}`).send({
      reserveGoalId: reserva.id,
      lines: [
        { month: hoje, kind: "INCOME", categoryId: sal, amount: "5000" },
        { month: hoje, kind: "VARIABLE", categoryId: mercado, amount: "1000" },
        { month: hoje, kind: "RESERVE", amount: "200" },
        { month: hoje, kind: "GOAL", goalId: viagem.id, amount: "300" },
      ],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    // Objetivo da reserva não entra como aporte comum
    expect((await f.agent.put(`/api/period-plans/${p.id}`).send({ lines: [{ month: hoje, kind: "RESERVE", amount: "0" }, { month: hoje, kind: "GOAL", goalId: reserva.id, amount: "1" }] })).status).toBe(400);

    await lancar(f, "INCOME", "5000", hoje, { categoryId: sal });
    await lancar(f, "EXPENSE", "400", hoje, { categoryId: mercado });
    await lancar(f, "EXPENSE", "50", hoje, { categoryId: f.categoria("Lazer") });
    await lancar(f, "EXPENSE", "999", hoje, { categoryId: mercado, ignoreInTotals: true });
    await lancar(f, "EXPENSE", "70", hoje, { categoryId: mercado, status: "PENDING" });
    await prisma.goalEntry.create({ data: { goalId: reserva.id, kind: "DEPOSIT", amount: "150", date: new Date() } });
    await prisma.goalEntry.create({ data: { goalId: viagem.id, kind: "DEPOSIT", amount: "300", date: new Date() } });

    const d = await f.agent.get(`/api/period-plans/${p.id}`);
    const m = d.body.months[0];
    expect(m.state).toBe("CURRENT");
    expect(m.income).toMatchObject({ planned: "5000.00", realized: "5000.00", percent: 100 });
    expect(linha(m.variable, "Mercado")).toMatchObject({ planned: "1000.00", realized: "400.00", percent: 40, unplanned: false });
    expect(linha(m.variable, "Lazer")).toMatchObject({ planned: "0.00", realized: "50.00", unplanned: true });
    expect(m.variable).toMatchObject({ planned: "1000.00", realized: "450.00", percent: 45 });
    expect(m.reserve).toMatchObject({ planned: "200.00", realized: "150.00", percent: 75 });
    expect(m.reserve.goal).toMatchObject({ name: "Reserva", remaining: "9850.00" });
    expect(m.goals).toMatchObject({ planned: "300.00", realized: "300.00" });
    // A despesa avulsa agendada entra nas comprometidas (automático)
    expect(m.committed).toMatchObject({ pending: "70.00", planned: "70.00", realized: "0.00" });
    // Previsto: 5000 − 1000 − 70 − 200 − 300 = 3430; real: 5000 − 450 − 150 − 300 = 4100
    expect(m.slack).toMatchObject({ planned: "3430.00", realized: "4100.00", negative: false });

    // Lista com o resumo da folga por mês
    const lista = await f.agent.get("/api/period-plans");
    expect(lista.body.plans[0].slack[0]).toMatchObject({ month: hoje, planned: "3430.00", realized: "4100.00" });
  });
});

describe("planejamento: ativo, limites do plano e permissões", () => {
  it("Grátis: só mensal e 1 ativo por vez; medidor em Meu plano", async () => {
    const f = await familiaLogada(app);
    await paraGratis(f.householdId);
    const tri = await f.agent.post("/api/period-plans").send({ period: "QUARTERLY", startMonth: prox(0) });
    expect(tri.status).toBe(403);
    expect(tri.body.code).toBe("LIMITE_PLANO");
    expect(tri.body.error).toContain("Família");

    const a = (await f.agent.post("/api/period-plans").send({ startMonth: prox(0) })).body;
    const b = (await f.agent.post("/api/period-plans").send({ startMonth: prox(1) })).body;
    expect((await f.agent.post(`/api/period-plans/${a.id}/activate`)).body.status).toBe("ACTIVE");
    const outro = await f.agent.post(`/api/period-plans/${b.id}/activate`);
    expect(outro.status).toBe(403);
    expect(outro.body.code).toBe("LIMITE_PLANO");

    const plano = await f.agent.get("/api/plano");
    expect(plano.body.usage.periodPlans).toEqual({ used: 1, limit: 1, quarterly: false });
    expect(plano.body.plans.find((p: { id: string }) => p.id === "FAMILIA")).toMatchObject({ planejamentos: null, planejamentoTrimestral: true });

    // Encerrar libera a vaga
    expect((await f.agent.post(`/api/period-plans/${a.id}/close`)).body.status).toBe("CLOSED");
    expect((await f.agent.post(`/api/period-plans/${b.id}/activate`)).status).toBe(200);
  });

  it("um mês só pode estar em um planejamento ativo; encerrado não muda mais", async () => {
    const f = await familiaLogada(app); // teste grátis do Família: trimestral liberado
    const tri = await f.agent.post("/api/period-plans").send({ period: "QUARTERLY", startMonth: prox(0) });
    expect(tri.status).toBe(201);
    const mensal = (await f.agent.post("/api/period-plans").send({ startMonth: prox(2) })).body;
    const fora = (await f.agent.post("/api/period-plans").send({ startMonth: prox(3) })).body;

    expect((await f.agent.post(`/api/period-plans/${tri.body.id}/activate`)).status).toBe(200);
    expect((await f.agent.post(`/api/period-plans/${tri.body.id}/activate`)).status).toBe(409);
    const choque = await f.agent.post(`/api/period-plans/${mensal.id}/activate`);
    expect(choque.status).toBe(409);
    expect(choque.body.error).toContain("já está em outro planejamento ativo");
    // Família: vários ativos, desde que em meses diferentes
    expect((await f.agent.post(`/api/period-plans/${fora.id}/activate`)).status).toBe(200);

    // Ativo ainda pode ser ajustado; a sugestão é só para rascunho
    expect((await f.agent.post(`/api/period-plans/${tri.body.id}/suggest`)).status).toBe(409);
    const ajuste = await f.agent.put(`/api/period-plans/${tri.body.id}`).send({ lines: [0, 1, 2].map((i) => ({ month: prox(i), kind: "RESERVE", amount: "50" })) });
    expect(ajuste.status).toBe(200);

    await f.agent.post(`/api/period-plans/${tri.body.id}/close`);
    expect((await f.agent.put(`/api/period-plans/${tri.body.id}`).send({ lines: [] })).status).toBe(409);
    expect((await f.agent.post(`/api/period-plans/${tri.body.id}/activate`)).status).toBe(409);
    expect((await f.agent.post(`/api/period-plans/${mensal.id}/activate`)).status).toBe(200);

    // Início: sem plano ativo no mês atual → null
    expect((await f.agent.get("/api/period-plans/current")).body.plan).toBeNull();
  });

  it("cada espaço vê só os seus; VIEWER lê mas não escreve", async () => {
    const dono = await familiaLogada(app, "Robson Martins");
    const outro = await familiaLogada(app, "Bruno Costa");
    const p = (await dono.agent.post("/api/period-plans").send({ startMonth: hoje })).body;
    expect((await outro.agent.get(`/api/period-plans/${p.id}`)).status).toBe(404);
    expect((await outro.agent.post(`/api/period-plans/${p.id}/activate`)).status).toBe(404);
    expect((await outro.agent.get("/api/period-plans")).body.plans).toHaveLength(0);

    const leitor = await familiaLogada(app, "Leitor");
    const conv = await dono.agent.post("/api/family/invites").set("Origin", ORIGIN).send({ role: "VIEWER" });
    const token = conv.body.url.split("/convite/")[1];
    expect((await leitor.agent.post(`/api/invites/${token}/accept`)).status).toBe(200);
    await leitor.agent.post(`/api/households/${dono.householdId}/activate`);

    expect((await leitor.agent.get("/api/period-plans")).body.plans).toHaveLength(1);
    expect((await leitor.agent.get(`/api/period-plans/${p.id}`)).status).toBe(200);
    expect((await leitor.agent.get("/api/period-plans/current")).status).toBe(200);
    expect((await leitor.agent.post("/api/period-plans").send({ startMonth: hoje })).status).toBe(403);
    expect((await leitor.agent.put(`/api/period-plans/${p.id}`).send({ lines: [{ month: hoje, kind: "RESERVE", amount: "0" }] })).status).toBe(403);
    expect((await leitor.agent.post(`/api/period-plans/${p.id}/suggest`)).status).toBe(403);
    expect((await leitor.agent.post(`/api/period-plans/${p.id}/activate`)).status).toBe(403);
    expect((await leitor.agent.post(`/api/period-plans/${p.id}/close`)).status).toBe(403);
    expect((await leitor.agent.delete(`/api/period-plans/${p.id}`)).status).toBe(403);
    expect((await dono.agent.delete(`/api/period-plans/${p.id}`)).status).toBe(204);
  });
});

describe("planejamento: integração com Projetos de compra", () => {
  it("mês com planejamento ATIVO usa a folga planejada no melhor mês; rascunho não muda nada", async () => {
    const f = await familiaLogada(app);
    for (const i of [1, 2, 3]) {
      const m = somarMeses(hoje, -i);
      await lancar(f, "INCOME", "5000", m, { categoryId: f.categoria("Salário") });
      await lancar(f, "EXPENSE", "4000", m, { categoryId: f.categoria("Mercado") });
    }
    // Folga base 1.000: 3x de 150 cabe em 30% (300) já no mês que vem
    const proj = await f.agent.post("/api/purchase-projects").send({ name: "Sofá", estimatedAmount: "450", payment: "INSTALLMENTS", installments: 3 });
    expect(proj.status).toBe(201);
    const sugestao = async () => (await f.agent.get("/api/purchase-projects/plan")).body;
    expect((await sugestao()).suggestions[0]).toMatchObject({ fits: true, month: prox(0) });

    // Rascunho com folga planejada pequena no mês que vem: ainda não conta
    const p = (await f.agent.post("/api/period-plans").send({ startMonth: prox(0) })).body;
    const r = await f.agent.put(`/api/period-plans/${p.id}`).send({
      lines: [
        { month: prox(0), kind: "INCOME", categoryId: f.categoria("Salário"), amount: "5000" },
        { month: prox(0), kind: "VARIABLE", categoryId: f.categoria("Mercado"), amount: "4600" },
        { month: prox(0), kind: "RESERVE", amount: "100" },
      ],
    });
    expect(r.status).toBe(200);
    // O projeto aparece no mês do planejamento (parcela 1/3) e entra na folga prevista
    expect(r.body.months[0].projects.items).toEqual([{ projectId: proj.body.id, name: "Sofá", payment: "INSTALLMENTS", amount: "150.00", installment: "1/3" }]);
    expect(r.body.months[0].slack).toMatchObject({ planned: "150.00", forProjects: "300.00" });
    expect((await sugestao()).months[0]).toMatchObject({ planned: false, baseSlack: "1000.00" });

    // Ativo: folga planejada (5.000 − 4.600 − 100 = 300) no lugar da base; 150 > 30% de 300 → começa um mês depois
    expect((await f.agent.post(`/api/period-plans/${p.id}/activate`)).status).toBe(200);
    const depois = await sugestao();
    expect(depois.months[0]).toMatchObject({ month: prox(0), planned: true, baseSlack: "400.00", reserve: "100.00", slack: "300.00", projects: "0.00" });
    expect(depois.months[1]).toMatchObject({ planned: false, baseSlack: "1000.00" });
    expect(depois.suggestions[0]).toMatchObject({ fits: true, month: prox(1) });
    expect(depois.suggestions[0].reason).toContain(prox(1).slice(0, 4));

    // No planejamento, o projeto saiu do mês (agora começa no seguinte)
    const det = await f.agent.get(`/api/period-plans/${p.id}`);
    expect(det.body.months[0].projects.items).toEqual([]);
    expect(det.body.months[0].slack.planned).toBe("300.00");

    // Encerrado: volta à folga base
    await f.agent.post(`/api/period-plans/${p.id}/close`);
    expect((await sugestao()).suggestions[0]).toMatchObject({ month: prox(0) });
  });
});

describe("planejamento: fixas por repetição e cartão do Início", () => {
  it("despesa lançada à mão com valor parecido (±10%) em todos os meses vira fixa; recorrência real tem prioridade", async () => {
    const f = await familiaLogada(app);
    const sal = f.categoria("Salário");
    const moradia = f.categoria("Moradia");
    const mercado = f.categoria("Mercado");
    const lazer = f.categoria("Lazer");
    const saude = f.categoria("Saúde");
    const aluguel = ["1900", "1900", "1900"];
    const mercadoPorMes = ["900", "1200", "600"]; // varia demais → variável
    const saudePorMes = ["300", "310", "0"]; // falta em um mês → variável
    for (const i of [1, 2, 3]) {
      const m = somarMeses(hoje, -i);
      await lancar(f, "INCOME", "5000", m, { categoryId: sal });
      await lancar(f, "EXPENSE", aluguel[i - 1], m, { categoryId: moradia }); // sem recorrência
      await lancar(f, "EXPENSE", mercadoPorMes[i - 1], m, { categoryId: mercado });
      if (saudePorMes[i - 1] !== "0") await lancar(f, "EXPENSE", saudePorMes[i - 1], m, { categoryId: saude });
      // Lazer: tem recorrência real (100) e um avulso estável (50) → avulso segue variável
      await lancar(f, "EXPENSE", "100", m, { categoryId: lazer, recurrence: "REPEAT" });
      await lancar(f, "EXPENSE", i === 1 ? "52" : "50", m, { categoryId: lazer });
    }
    const r = await f.agent.post("/api/period-plans").send({ period: "MONTHLY", startMonth: prox(0), suggest: true });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const m = r.body.months[0];
    expect(linha(m.fixed, "Moradia")!.planned).toBe("1900.00");
    expect(linha(m.variable, "Moradia")).toBeUndefined();
    expect(linha(m.fixed, "Lazer")!.planned).toBe("100.00");
    expect(linha(m.variable, "Lazer")!.planned).toBe("50.67");
    expect(linha(m.variable, "Mercado")!.planned).toBe("900.00");
    expect(linha(m.variable, "Saúde")!.planned).toBe("203.33");
    expect(m.fixed.planned).toBe("2000.00");

    // No mês corrente, o aluguel lançado à mão conta como realizado da linha fixa (não "fora do plano")
    const atual = (await f.agent.post("/api/period-plans").send({ startMonth: hoje, suggest: true })).body;
    await lancar(f, "EXPENSE", "1900", hoje, { categoryId: moradia });
    const d = (await f.agent.get(`/api/period-plans/${atual.id}`)).body.months[0];
    expect(linha(d.fixed, "Moradia")).toMatchObject({ planned: "1900.00", realized: "1900.00", unplanned: false });
    expect(linha(d.variable, "Moradia")).toBeUndefined();
  });

  it("variação acima de 10% em um mês mantém a categoria como variável", async () => {
    const f = await familiaLogada(app);
    const contas = f.categoria("Moradia");
    for (const [i, v] of [[1, "300"], [2, "330"], [3, "380"]] as const) await lancar(f, "EXPENSE", v, somarMeses(hoje, -i), { categoryId: contas });
    const m = (await f.agent.post("/api/period-plans").send({ startMonth: prox(0), suggest: true })).body.months[0];
    expect(m.fixed.planned).toBe("0.00");
    expect(linha(m.variable, "Moradia")!.planned).toBe("336.67");
  });

  it("/current?month= devolve o planejamento ativo que cobre o mês escolhido no Início", async () => {
    const f = await familiaLogada(app);
    await paraGratis(f.householdId);
    const p = (await f.agent.post("/api/period-plans").send({ startMonth: prox(0) })).body;
    await f.agent.put(`/api/period-plans/${p.id}`).send({
      lines: [
        { month: prox(0), kind: "INCOME", categoryId: f.categoria("Salário"), amount: "5000" },
        { month: prox(0), kind: "FIXED", categoryId: f.categoria("Moradia"), amount: "1900" },
        { month: prox(0), kind: "RESERVE", amount: "100" },
      ],
    });
    // Rascunho: nada no Início
    expect((await f.agent.get(`/api/period-plans/current?month=${prox(0)}`)).body).toEqual({ plan: null, month: { month: prox(0) } });
    expect((await f.agent.post(`/api/period-plans/${p.id}/activate`)).status).toBe(200);

    const c = await f.agent.get(`/api/period-plans/current?month=${prox(0)}`);
    expect(c.status).toBe(200);
    expect(c.body.plan).toMatchObject({ id: p.id, status: "ACTIVE" });
    expect(c.body.month).toMatchObject({ month: prox(0), state: "FUTURE", expenses: { planned: "1900.00", realized: null }, slack: { planned: "3000.00" } });
    // Mês atual (sem planejamento) e padrão sem parâmetro
    expect((await f.agent.get(`/api/period-plans/current?month=${hoje}`)).body).toEqual({ plan: null, month: { month: hoje } });
    expect((await f.agent.get("/api/period-plans/current")).body.month.month).toBe(hoje);
    expect((await f.agent.get("/api/period-plans/current?month=2027-13")).status).toBe(400);
  });
});
