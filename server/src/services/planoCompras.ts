import type { Prisma, PurchaseProject, PurchaseProjectItem } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { Decimal, ZERO, intervaloDoMes, partesLocais, somarMeses } from "../lib/money.js";
import { calcularProgresso, dadosProgresso, diaLocal, somasPorObjetivo } from "./objetivos.js";
import { HORIZONTE, MESES_OLHADOS, TETO_PADRAO, planejarCompras, type Compromissos, type MesHistorico, type MesPlanejado, type Reserva } from "./projetosCompra.js";

// ─────────────────────────────────────────────
// Projetos de compra: busca no banco o que o cálculo puro (projetosCompra.ts) precisa.
// Regras de soma iguais às do resumo: só confirmados, sem ajustes de saldo, sem transferências,
// sem "Ignorar nos totais"; compra no cartão conta no mês da fatura (invoiceMonth).
// ─────────────────────────────────────────────

const MESES_HISTORICO = 3;

// Total = soma dos itens; sem itens, o valor estimado manual
export function totalDoProjeto(p: PurchaseProject & { items: PurchaseProjectItem[] }) {
  if (p.items.length) return p.items.reduce((s, i) => s.plus(i.unitPrice.times(i.quantity)), ZERO);
  return p.estimatedAmount ?? ZERO;
}

// Parcela de compra parcelada (cartão ou "Parcelar" em Lançamentos). Repetidas e fixas não contam:
// elas são gasto recorrente e já fazem parte da média.
type ComParcela = { installmentTotal: number | null; recurrence: "INSTALLMENT" | "REPEAT" | "FIXED" | null };
export const ehParcela = (t: ComParcela) => (t.installmentTotal ?? 0) > 1 && t.recurrence !== "REPEAT" && t.recurrence !== "FIXED";

export const mesDoLancamento = (t: { invoiceMonth: string | null; date: Date }) => t.invoiceMonth ?? partesLocais(t.date).mes;

// Meses completos de histórico (até 3), contando do primeiro lançamento do espaço
export async function mesesDeHistorico(householdId: string, mesAtual: string) {
  const primeiro = await prisma.transaction.findFirst({
    where: { householdId, type: { in: ["INCOME", "EXPENSE"] }, status: "CONFIRMED", isAdjustment: false },
    orderBy: { date: "asc" },
    select: { date: true },
  });
  if (!primeiro) return [];
  const inicio = partesLocais(primeiro.date).mes;
  const meses: string[] = [];
  for (let i = MESES_HISTORICO; i >= 1; i--) {
    const m = somarMeses(mesAtual, -i);
    if (m >= inicio) meses.push(m);
  }
  return meses;
}

// Receitas e despesas que contam nos meses (regras do resumo). Serve para o histórico
// e para o realizado do Planejamento.
export function filtroDosMeses(householdId: string, meses: string[]): Prisma.TransactionWhereInput {
  return {
    householdId,
    status: "CONFIRMED",
    isAdjustment: false,
    ignoreInTotals: false,
    type: { in: ["INCOME", "EXPENSE"] },
    OR: [
      { invoiceMonth: null, date: { gte: intervaloDoMes(meses[0]).gte, lt: intervaloDoMes(meses[meses.length - 1]).lt } },
      { invoiceMonth: { in: meses } },
    ],
  };
}

export async function historicoDoEspaco(householdId: string, mesAtual: string): Promise<MesHistorico[]> {
  const meses = await mesesDeHistorico(householdId, mesAtual);
  if (!meses.length) return [];
  const lancamentos = await prisma.transaction.findMany({
    where: filtroDosMeses(householdId, meses),
    select: { type: true, amount: true, date: true, invoiceMonth: true, installmentTotal: true, recurrence: true },
  });
  const somas = new Map(meses.map((m) => [m, { receitas: ZERO, despesas: ZERO }]));
  for (const t of lancamentos) {
    const s = somas.get(mesDoLancamento(t));
    if (!s) continue;
    if (t.type === "INCOME") s.receitas = s.receitas.plus(t.amount);
    // Parcelas saem do histórico: as futuras entram mês a mês, sem contar duas vezes
    else if (!ehParcela(t)) s.despesas = s.despesas.plus(t.amount);
  }
  return meses.map((mes) => ({ mes, ...somas.get(mes)! }));
}

export async function compromissosFuturos(householdId: string, mesInicial: string): Promise<Record<string, Compromissos>> {
  const meses = Array.from({ length: MESES_OLHADOS }, (_, i) => somarMeses(mesInicial, i));
  const mapa: Record<string, Compromissos> = Object.fromEntries(meses.map((m) => [m, { parcelas: ZERO, pendentes: ZERO }]));
  const comum = { householdId, type: "EXPENSE" as const, isAdjustment: false, ignoreInTotals: false };

  // Parcelas de cartão já lançadas, no mês da fatura (qualquer situação)
  const parcelas = await prisma.transaction.findMany({
    where: { ...comum, invoiceMonth: { in: meses }, installmentTotal: { gt: 1 } },
    select: { amount: true, invoiceMonth: true },
  });
  for (const p of parcelas) mapa[p.invoiceMonth!].parcelas = mapa[p.invoiceMonth!].parcelas.plus(p.amount);

  // Despesas pendentes/agendadas fora do cartão (parceladas ou avulsas). Repetidas e fixas
  // já estão na média do histórico.
  const pendentes = await prisma.transaction.findMany({
    where: {
      ...comum,
      status: "PENDING",
      invoiceMonth: null,
      date: { gte: intervaloDoMes(meses[0]).gte, lt: intervaloDoMes(meses[meses.length - 1]).lt },
      OR: [{ recurrence: null }, { recurrence: "INSTALLMENT" }],
    },
    select: { amount: true, date: true },
  });
  for (const p of pendentes) {
    const m = partesLocais(p.date).mes;
    if (mapa[m]) mapa[m].pendentes = mapa[m].pendentes.plus(p.amount);
  }
  return mapa;
}

// Aporte mensal da reserva de emergência (objetivo escolhido nas configurações)
export async function reservaDoEspaco(householdId: string, emergencyGoalId: string | null | undefined): Promise<Reserva> {
  if (!emergencyGoalId) return null;
  const g = await prisma.goal.findFirst({ where: { id: emergencyGoalId, householdId, status: "ACTIVE" } });
  if (!g) return null;
  const hoje = diaLocal();
  const somas = (await somasPorObjetivo([g.id])).get(g.id)!;
  const p = calcularProgresso(dadosProgresso(g), somas.dep, somas.ret, hoje);
  if (p.reached || p.remaining.lte(0)) return null;
  // Com prazo no futuro: o aporte sugerido do objetivo. Sem prazo (ou prazo vencido): 12 meses.
  const aporte = p.perMonth && g.targetDate && g.targetDate >= hoje ? p.perMonth : p.remaining.div(HORIZONTE).toDecimalPlaces(2, Decimal.ROUND_UP);
  return { nome: g.name, aporteMensal: aporte, falta: p.remaining };
}

// Meses com planejamento ATIVO (Planejamento do mês/trimestre) a partir de "mesInicial":
// a folga planejada substitui a folga base no cálculo do melhor mês.
export async function mesesPlanejados(householdId: string, mesInicial: string): Promise<Record<string, MesPlanejado>> {
  const linhas = await prisma.periodPlanLine.findMany({
    where: { month: { gte: mesInicial }, plan: { householdId, status: "ACTIVE" } },
    select: { month: true, kind: true, amount: true },
  });
  const mapa: Record<string, MesPlanejado> = {};
  for (const l of linhas) {
    const m = (mapa[l.month] ??= { base: ZERO, reserva: ZERO });
    if (l.kind === "INCOME") m.base = m.base.plus(l.amount);
    else if (l.kind === "RESERVE") m.reserva = m.reserva.plus(l.amount);
    else m.base = m.base.minus(l.amount); // FIXED, VARIABLE e GOAL
  }
  // Plano ativo sem nenhuma linha no mês ainda conta (folga planejada zero)
  const planos = await prisma.periodPlan.findMany({ where: { householdId, status: "ACTIVE" }, select: { startMonth: true, period: true } });
  for (const p of planos) {
    for (let i = 0; i < (p.period === "QUARTERLY" ? 3 : 1); i++) {
      const m = somarMeses(p.startMonth, i);
      if (m >= mesInicial) mapa[m] ??= { base: ZERO, reserva: ZERO };
    }
  }
  return mapa;
}

export async function calcularPlanoDoEspaco(householdId: string, mesAtual: string) {
  const mesInicial = somarMeses(mesAtual, 1);
  const config = await prisma.purchasePlanSettings.findUnique({ where: { householdId } });
  const [historico, compromissos, reserva, projetos, planejados] = await Promise.all([
    historicoDoEspaco(householdId, mesAtual),
    compromissosFuturos(householdId, mesInicial),
    reservaDoEspaco(householdId, config?.emergencyGoalId),
    prisma.purchaseProject.findMany({
      where: { householdId, status: "PLANNED" },
      include: { items: true },
      orderBy: [{ position: "asc" }, { createdAt: "asc" }],
    }),
    mesesPlanejados(householdId, mesInicial),
  ]);
  const r = planejarCompras({
    mesInicial,
    historico,
    compromissos,
    reserva,
    tetoPercent: config?.ceilingPercent ?? TETO_PADRAO,
    projetos: projetos.map((p) => ({ id: p.id, nome: p.name, total: totalDoProjeto(p), pagamento: p.payment, parcelas: p.installments })),
    planejados,
  });
  return {
    ...r,
    firstMonth: mesInicial,
    reserve: reserva ? { name: reserva.nome, monthly: reserva.aporteMensal.toFixed(2), remaining: reserva.falta.toFixed(2) } : null,
  };
}
