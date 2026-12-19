import type { PeriodPlan, PeriodPlanLine, PeriodPlanLineKind, Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { Decimal, ZERO, intervaloDoMes, mesAtual, somarMeses } from "../lib/money.js";
import { calcularProgresso, dadosProgresso, diaLocal, somasPorObjetivo } from "./objetivos.js";
import { ativoNoMes, incluirOrcamento, metaFixaDoMes } from "./orcamentos.js";
import { mapaDePais, porcoes, selecionarPorcoes } from "./porcoes.js";
import { calcularPlanoDoEspaco, compromissosFuturos, ehParcela, filtroDosMeses, mesDoLancamento, mesesDeHistorico, reservaDoEspaco } from "./planoCompras.js";
import { nomeDoMes } from "./projetosCompra.js";

// ─────────────────────────────────────────────
// Planejamento do mês e do trimestre (sem IA).
// Linhas editáveis: receitas, despesas fixas, despesas variáveis, reserva de emergência (obrigatória)
// e aportes em objetivos. Automáticas (só leitura, calculadas na hora): parcelas já comprometidas
// (reaproveita compromissosFuturos dos Projetos de compra) e os projetos de compra sugeridos no mês.
// Realizado: mesmas regras do resumo (só efetivados, sem transferências, sem ajustes, sem
// "Ignorar nos totais", cartão no mês da fatura). Subcategorias somam na categoria-pai.
// ─────────────────────────────────────────────

type D = Prisma.Decimal;
type Tipo = "MONTHLY" | "QUARTERLY";

export const MESES_DO_TIPO: Record<Tipo, number> = { MONTHLY: 1, QUARTERLY: 3 };
export const mesesDoPlano = (p: { startMonth: string; period: Tipo }) => Array.from({ length: MESES_DO_TIPO[p.period] }, (_, i) => somarMeses(p.startMonth, i));

const centavos = (v: D) => v.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
const somar = (l: D[]) => l.reduce((s, v) => s.plus(v), ZERO);

// Classe de uma despesa: fixa (repetida/fixa mensal), parcela (compra parcelada) ou variável (o resto)
export type Classe = "FIXED" | "VARIABLE" | "PARCELA";
export function classeDaDespesa(t: { recurrence: "INSTALLMENT" | "REPEAT" | "FIXED" | null; installmentTotal: number | null }): Classe {
  if (t.recurrence === "REPEAT" || t.recurrence === "FIXED") return "FIXED";
  if (ehParcela(t)) return "PARCELA";
  return "VARIABLE";
}

// Folga prevista = receitas − (fixas + variáveis + parcelas + reserva + objetivos + projetos)
export type Totais = { receitas: D; fixas: D; variaveis: D; parcelas: D; reserva: D; objetivos: D; projetos: D };
export const folgaDoMes = (t: Totais) => t.receitas.minus(t.fixas).minus(t.variaveis).minus(t.parcelas).minus(t.reserva).minus(t.objetivos).minus(t.projetos);

// Folga que os Projetos de compra usam quando o mês tem planejamento ativo (sem parcelas e projetos,
// que o cálculo do melhor mês desconta por conta própria)
export const folgaParaProjetos = (t: Omit<Totais, "parcelas" | "projetos">) => t.receitas.minus(t.fixas).minus(t.variaveis).minus(t.reserva).minus(t.objetivos);

// Chave das somas por categoria ("" = sem categoria)
const chave = (kind: string, categoria: string | null) => `${kind}:${categoria ?? ""}`;

// ── Sugestão ──────────────────────────────────

export type LinhaNova = { month: string; kind: PeriodPlanLineKind; categoryId: string | null; goalId: string | null; amount: D };

const selecionarLancamento = { ...selecionarPorcoes, type: true, date: true, invoiceMonth: true, recurrence: true, installmentTotal: true } satisfies Prisma.TransactionSelect;
type Lancamento = Prisma.TransactionGetPayload<{ select: typeof selecionarLancamento }>;

// Soma por mês → (tipo:categoria) → valor. Tipos: INCOME, FIXED, VARIABLE, PARCELA
function somarPorClasse(lista: Lancamento[], pais: Map<string, string>) {
  const porMes = new Map<string, Map<string, D>>();
  for (const t of lista) {
    const mes = mesDoLancamento(t);
    const kind = t.type === "INCOME" ? "INCOME" : classeDaDespesa(t);
    const m = porMes.get(mes) ?? new Map<string, D>();
    porMes.set(mes, m);
    for (const p of porcoes(t)) {
      const cat = p.categoryId ? (pais.get(p.categoryId) ?? p.categoryId) : null;
      const k = chave(kind, cat);
      m.set(k, (m.get(k) ?? ZERO).plus(p.amount));
    }
  }
  return porMes;
}

const separarChave = (k: string) => {
  const [kind, cat] = k.split(":");
  return { kind, categoryId: cat || null };
};

export const TOLERANCIA_FIXA = new Decimal("0.10");

// Categorias de despesa "fixas por repetição": sem recorrência real (repetida/fixa) no histórico, mas com
// despesa variável em TODOS os meses do histórico (no mínimo 2) e cada mês a até ±10% da média.
// Ex.: aluguel lançado à mão todo mês. Recorrências reais continuam tendo prioridade.
export function fixasPorRepeticao(porMes: Map<string, Map<string, D>>, historico: string[]): (string | null)[] {
  if (historico.length < 2) return [];
  const comRecorrencia = new Set<string>();
  const valores = new Map<string, D[]>();
  for (const mes of historico) {
    for (const [k, v] of porMes.get(mes) ?? []) {
      const { kind, categoryId } = separarChave(k);
      if (kind === "FIXED") comRecorrencia.add(categoryId ?? "");
      if (kind === "VARIABLE" && v.gt(0)) valores.set(categoryId ?? "", [...(valores.get(categoryId ?? "") ?? []), v]);
    }
  }
  const fixas: (string | null)[] = [];
  for (const [cat, lista] of valores) {
    if (!cat || comRecorrencia.has(cat) || lista.length !== historico.length) continue; // "sem categoria" nunca vira fixa
    const media = somar(lista).div(lista.length);
    if (lista.every((v) => v.minus(media).abs().lte(media.times(TOLERANCIA_FIXA)))) fixas.push(cat);
  }
  return fixas;
}

// No realizado, a despesa variável de uma categoria planejada como fixa (e não como variável) conta como fixa
export function realizadoConformePlano(real: Map<string, D>, linhasDoMes: Pick<PeriodPlanLine, "kind" | "categoryId">[]) {
  const fixas = new Set(linhasDoMes.filter((l) => l.kind === "FIXED").map((l) => l.categoryId ?? ""));
  const variaveis = new Set(linhasDoMes.filter((l) => l.kind === "VARIABLE").map((l) => l.categoryId ?? ""));
  const out = new Map(real);
  for (const [k, v] of real) {
    const { kind, categoryId } = separarChave(k);
    const c = categoryId ?? "";
    if (kind !== "VARIABLE" || !c || !fixas.has(c) || variaveis.has(c)) continue;
    const kf = chave("FIXED", categoryId);
    out.set(kf, (out.get(kf) ?? ZERO).plus(v));
    out.delete(k);
  }
  return out;
}

// Preenche as linhas pela média dos últimos 3 meses completos por categoria (regras do resumo).
// Receitas e fixas: se o mês já tem lançamentos repetidos/fixos agendados na categoria, vale o agendado.
// Variáveis: se a categoria tem orçamento mensal com meta fixa no mês, vale a meta.
// Reserva: aporte mensal da reserva (como nos Projetos de compra), sem passar do que falta.
// Objetivos: "guardar por mês" dos objetivos ativos com data alvo, sem passar do que falta.
export async function gerarSugestao(householdId: string, plano: Pick<PeriodPlan, "startMonth" | "period" | "reserveGoalId">): Promise<LinhaNova[]> {
  const meses = mesesDoPlano(plano);
  const hoje = mesAtual();
  const [historico, pais] = await Promise.all([mesesDeHistorico(householdId, hoje), mapaDePais(householdId)]);
  const n = historico.length;

  // Média do histórico por tipo:categoria
  const media = new Map<string, D>();
  if (n) {
    const lista = await prisma.transaction.findMany({ where: filtroDosMeses(householdId, historico), select: selecionarLancamento });
    const porMes = somarPorClasse(lista, pais);
    for (const somas of porMes.values()) for (const [k, v] of somas) media.set(k, (media.get(k) ?? ZERO).plus(v));
    for (const [k, v] of media) media.set(k, centavos(v.div(n)));
    // Variável que se repete com valor parecido em todos os meses do histórico vira fixa
    for (const cat of fixasPorRepeticao(porMes, historico)) {
      const kv = chave("VARIABLE", cat);
      media.set(chave("FIXED", cat), media.get(kv)!);
      media.delete(kv);
    }
  }

  // Repetidos/fixos já agendados nos meses do plano (qualquer situação)
  const agendados = await prisma.transaction.findMany({
    where: {
      householdId,
      isAdjustment: false,
      ignoreInTotals: false,
      type: { in: ["INCOME", "EXPENSE"] },
      recurrence: { in: ["REPEAT", "FIXED"] },
      OR: [{ invoiceMonth: null, date: { gte: intervaloDoMes(meses[0]).gte, lt: intervaloDoMes(meses[meses.length - 1]).lt } }, { invoiceMonth: { in: meses } }],
    },
    select: selecionarLancamento,
  });
  const agendadoPorMes = somarPorClasse(agendados, pais);

  // Orçamentos mensais de despesa com uma categoria (de primeiro nível) e meta fixa
  const orcamentos = await prisma.budget.findMany({
    where: { householdId, kind: "EXPENSE", isGroup: false, period: "MONTHLY", goalType: "FIXED" },
    include: incluirOrcamento,
    orderBy: { createdAt: "asc" },
  });
  const comUmaCategoria = orcamentos.filter((b) => b.categories.length === 1 && !pais.has(b.categories[0].categoryId));

  const linhas: LinhaNova[] = [];
  for (const mes of meses) {
    const agendado = agendadoPorMes.get(mes) ?? new Map<string, D>();
    const valores = new Map<string, D>();
    for (const [k, v] of media) {
      const { kind } = separarChave(k);
      if (kind !== "PARCELA") valores.set(k, v); // parcelas são automáticas
    }
    // Receitas e fixas: o agendado no mês manda na categoria
    for (const [k, v] of agendado) {
      const { kind } = separarChave(k);
      if (kind === "INCOME" || kind === "FIXED") valores.set(k, v);
    }
    // Variáveis: meta do orçamento da categoria no mês
    const comMeta = new Set<string>();
    for (const b of comUmaCategoria) {
      const k = chave("VARIABLE", b.categories[0].categoryId);
      if (!ativoNoMes(b, mes) || comMeta.has(k)) continue; // vale o orçamento mais antigo da categoria
      comMeta.add(k);
      valores.set(k, metaFixaDoMes(b, mes));
    }
    for (const [k, v] of valores) {
      if (v.lte(0)) continue;
      const { kind, categoryId } = separarChave(k);
      linhas.push({ month: mes, kind: kind as PeriodPlanLineKind, categoryId, goalId: null, amount: v });
    }
  }

  // Reserva de emergência: uma linha por mês (obrigatória, pode ser 0)
  const reserva = await reservaDoEspaco(householdId, plano.reserveGoalId);
  let reservado = ZERO;
  for (const mes of meses) {
    let v = ZERO;
    if (reserva && reservado.lt(reserva.falta)) v = Decimal.min(reserva.aporteMensal, reserva.falta.minus(reservado));
    reservado = reservado.plus(v);
    linhas.push({ month: mes, kind: "RESERVE", categoryId: null, goalId: null, amount: v });
  }

  // Outros objetivos ativos com data alvo
  const objetivos = await prisma.goal.findMany({
    where: { householdId, status: "ACTIVE", targetDate: { not: null }, ...(plano.reserveGoalId ? { id: { not: plano.reserveGoalId } } : {}) },
    orderBy: { createdAt: "asc" },
  });
  const somas = await somasPorObjetivo(objetivos.map((g) => g.id));
  const dia = diaLocal();
  for (const g of objetivos) {
    const s = somas.get(g.id)!;
    const p = calcularProgresso(dadosProgresso(g), s.dep, s.ret, dia);
    if (p.reached || !p.perMonth || p.perMonth.lte(0) || (g.targetDate ?? "") < dia) continue;
    let guardado = ZERO;
    for (const mes of meses) {
      if (guardado.gte(p.remaining)) break;
      const v = Decimal.min(p.perMonth, p.remaining.minus(guardado));
      guardado = guardado.plus(v);
      linhas.push({ month: mes, kind: "GOAL", categoryId: null, goalId: g.id, amount: v });
    }
  }
  return linhas;
}

// Reserva obrigatória: garante uma linha RESERVE (0) em cada mês
export function comReservaEmTodosOsMeses(plano: Pick<PeriodPlan, "startMonth" | "period">, linhas: LinhaNova[]) {
  const faltam = mesesDoPlano(plano).filter((m) => !linhas.some((l) => l.kind === "RESERVE" && l.month === m));
  return [...linhas, ...faltam.map((month) => ({ month, kind: "RESERVE" as const, categoryId: null, goalId: null, amount: ZERO }))];
}

// ── Detalhe (previsto × realizado) ────────────

type Categoria = { id: string; name: string; color: string; icon: string; type: "INCOME" | "EXPENSE" };
type Linha = { categoryId: string | null; goalId: string | null; name: string; color: string | null; icon: string | null; planned: string; realized: string | null; percent: number | null; unplanned: boolean };

const percentual = (realizado: D | null, previsto: D) => (realizado == null ? null : previsto.gt(0) ? realizado.div(previsto).times(100).toDecimalPlaces(0, Decimal.ROUND_DOWN).toNumber() : realizado.gt(0) ? 100 : 0);

type Projetado = { projectId: string; name: string; payment: "CASH" | "INSTALLMENTS"; amount: D; installment: string | null };

// Projetos de compra cuja sugestão cai em cada mês: à vista no mês sugerido; parcelado em cada mês das parcelas
export async function projetosPorMes(householdId: string): Promise<Map<string, Projetado[]>> {
  const [plano, projetos] = await Promise.all([
    calcularPlanoDoEspaco(householdId, mesAtual()),
    prisma.purchaseProject.findMany({ where: { householdId, status: "PLANNED" }, select: { id: true, name: true } }),
  ]);
  const nomes = new Map(projetos.map((p) => [p.id, p.name]));
  const mapa = new Map<string, Projetado[]>();
  const add = (mes: string, p: Projetado) => mapa.set(mes, [...(mapa.get(mes) ?? []), p]);
  for (const s of plano.suggestions) {
    if (!s.fits || !s.month) continue;
    const name = nomes.get(s.projectId) ?? "Projeto";
    if (s.payment === "CASH") add(s.month, { projectId: s.projectId, name, payment: "CASH", amount: new Decimal(s.total), installment: null });
    else for (let i = 0; i < s.installments; i++) add(somarMeses(s.month, i), { projectId: s.projectId, name, payment: "INSTALLMENTS", amount: new Decimal(s.installmentAmount!), installment: `${i + 1}/${s.installments}` });
  }
  return mapa;
}

type PlanoComLinhas = PeriodPlan & { lines: PeriodPlanLine[] };

export async function detalharPlano(plano: PlanoComLinhas, cache: { projetos?: Map<string, Projetado[]> } = {}) {
  const { householdId } = plano;
  const meses = mesesDoPlano(plano);
  const hoje = mesAtual();
  const mesesComRealizado = meses.filter((m) => m <= hoje);

  const goalIds = new Set(plano.lines.filter((l) => l.goalId).map((l) => l.goalId!));
  if (plano.reserveGoalId) goalIds.add(plano.reserveGoalId);

  const [categorias, pais, compromissos, projetos, realizados, entradas] = await Promise.all([
    prisma.category.findMany({ where: { householdId }, select: { id: true, name: true, color: true, icon: true, type: true } }),
    mapaDePais(householdId),
    compromissosFuturos(householdId, meses[0]),
    cache.projetos ? Promise.resolve(cache.projetos) : projetosPorMes(householdId),
    mesesComRealizado.length ? prisma.transaction.findMany({ where: filtroDosMeses(householdId, mesesComRealizado), select: selecionarLancamento }) : Promise.resolve([]),
    // Aportes do mês em objetivos (depósitos − retiradas), de todos os objetivos do espaço
    mesesComRealizado.length
      ? prisma.goalEntry.findMany({
          where: { goal: { householdId }, date: { gte: intervaloDoMes(mesesComRealizado[0]).gte, lt: intervaloDoMes(mesesComRealizado[mesesComRealizado.length - 1]).lt } },
          select: { goalId: true, kind: true, amount: true, date: true },
        })
      : Promise.resolve([]),
  ]);
  cache.projetos = projetos;
  const porId = new Map<string, Categoria>(categorias.map((c) => [c.id, c as Categoria]));
  const realizadoPorMes = somarPorClasse(realizados, pais);

  const aportes = new Map<string, Map<string, D>>(); // mês → objetivo → líquido
  for (const e of entradas) {
    const mes = mesDoLancamento({ invoiceMonth: null, date: e.date });
    const m = aportes.get(mes) ?? new Map<string, D>();
    aportes.set(mes, m);
    const v = e.kind === "DEPOSIT" ? e.amount : e.amount.neg();
    m.set(e.goalId, (m.get(e.goalId) ?? ZERO).plus(v));
    goalIds.add(e.goalId);
  }

  // Objetivos (nome e quanto falta)
  const objetivos = await prisma.goal.findMany({ where: { householdId, id: { in: [...goalIds] } } });
  const somas = await somasPorObjetivo(objetivos.map((g) => g.id));
  const dia = diaLocal();
  const infoObjetivo = new Map(
    objetivos.map((g) => {
      const s = somas.get(g.id)!;
      const p = calcularProgresso(dadosProgresso(g), s.dep, s.ret, dia);
      return [g.id, { id: g.id, name: g.name, color: g.color, icon: g.icon, status: g.status, target: g.targetAmount.toFixed(2), saved: p.saved.toFixed(2), remaining: p.remaining.toFixed(2), percent: p.percent }];
    }),
  );

  const nomeCategoria = (id: string | null) => {
    const c = id ? porId.get(id) : null;
    return { name: c?.name ?? "Sem categoria", color: c?.color ?? "#94a3b8", icon: c?.icon ?? null };
  };

  const months = meses.map((mes) => {
    const temRealizado = mes <= hoje;
    const doMes = plano.lines.filter((l) => l.month === mes);
    const real = realizadoConformePlano(realizadoPorMes.get(mes) ?? new Map<string, D>(), doMes);
    const realCat = (kind: string, cat: string | null) => (temRealizado ? (real.get(chave(kind, cat)) ?? ZERO) : null);

    // Seções por categoria: o que foi planejado + o que aconteceu sem estar no plano
    const secao = (kind: "INCOME" | "FIXED" | "VARIABLE") => {
      const linhas: Linha[] = doMes
        .filter((l) => l.kind === kind)
        .map((l) => {
          const r = realCat(kind, l.categoryId);
          return { categoryId: l.categoryId, goalId: null, ...nomeCategoria(l.categoryId), planned: l.amount.toFixed(2), realized: r?.toFixed(2) ?? null, percent: percentual(r, l.amount), unplanned: false };
        });
      if (temRealizado) {
        for (const [k, v] of real) {
          const s = separarChave(k);
          if (s.kind !== kind || v.lte(0) || linhas.some((l) => l.categoryId === s.categoryId)) continue;
          linhas.push({ categoryId: s.categoryId, goalId: null, ...nomeCategoria(s.categoryId), planned: "0.00", realized: v.toFixed(2), percent: 100, unplanned: true });
        }
      }
      linhas.sort((a, b) => Number(a.unplanned) - Number(b.unplanned) || Number(b.planned) - Number(a.planned));
      const planned = somar(doMes.filter((l) => l.kind === kind).map((l) => l.amount));
      const realized = temRealizado ? somar([...real].filter(([k]) => separarChave(k).kind === kind).map(([, v]) => v)) : null;
      return { lines: linhas, planned, realized };
    };

    const income = secao("INCOME");
    const fixed = secao("FIXED");
    const variable = secao("VARIABLE");

    // Parcelas já comprometidas (automático)
    const c = compromissos[mes] ?? { parcelas: ZERO, pendentes: ZERO };
    const committedPlanned = c.parcelas.plus(c.pendentes);
    const committedRealized = temRealizado ? somar([...real].filter(([k]) => separarChave(k).kind === "PARCELA").map(([, v]) => v)) : null;

    // Reserva de emergência (obrigatória)
    const linhaReserva = doMes.find((l) => l.kind === "RESERVE");
    const reservePlanned = linhaReserva?.amount ?? ZERO;
    const reserveRealized = temRealizado ? (plano.reserveGoalId ? (aportes.get(mes)?.get(plano.reserveGoalId) ?? ZERO) : ZERO) : null;

    // Objetivos (outros)
    const aportesMes = aportes.get(mes) ?? new Map<string, D>();
    const goalLines: Linha[] = doMes
      .filter((l) => l.kind === "GOAL")
      .map((l) => {
        const g = infoObjetivo.get(l.goalId!);
        const r = temRealizado ? (aportesMes.get(l.goalId!) ?? ZERO) : null;
        return { categoryId: null, goalId: l.goalId, name: g?.name ?? "Objetivo", color: g?.color ?? null, icon: g?.icon ?? null, planned: l.amount.toFixed(2), realized: r?.toFixed(2) ?? null, percent: percentual(r, l.amount), unplanned: false };
      });
    if (temRealizado) {
      for (const [goalId, v] of aportesMes) {
        if (goalId === plano.reserveGoalId || v.lte(0) || goalLines.some((l) => l.goalId === goalId)) continue;
        const g = infoObjetivo.get(goalId);
        goalLines.push({ categoryId: null, goalId, name: g?.name ?? "Objetivo", color: g?.color ?? null, icon: g?.icon ?? null, planned: "0.00", realized: v.toFixed(2), percent: 100, unplanned: true });
      }
    }
    const goalsPlanned = somar(doMes.filter((l) => l.kind === "GOAL").map((l) => l.amount));
    const goalsRealized = temRealizado ? somar(goalLines.map((l) => new Decimal(l.realized ?? 0))) : null;

    // Projetos de compra sugeridos no mês (automático)
    const proj = projetos.get(mes) ?? [];
    const projectsPlanned = somar(proj.map((p) => p.amount));

    const slackPlanned = folgaDoMes({ receitas: income.planned, fixas: fixed.planned, variaveis: variable.planned, parcelas: committedPlanned, reserva: reservePlanned, objetivos: goalsPlanned, projetos: projectsPlanned });
    // Folga real: receitas − todas as despesas efetivadas − aportes feitos (reserva e objetivos)
    const slackRealized = temRealizado
      ? income.realized!.minus(fixed.realized!).minus(variable.realized!).minus(committedRealized!).minus(reserveRealized!).minus(goalsRealized!)
      : null;

    const fmt = (s: { lines: Linha[]; planned: D; realized: D | null }) => ({ lines: s.lines, planned: s.planned.toFixed(2), realized: s.realized?.toFixed(2) ?? null, percent: percentual(s.realized, s.planned) });
    return {
      month: mes,
      label: nomeDoMes(mes),
      state: mes < hoje ? "PAST" : mes === hoje ? "CURRENT" : "FUTURE",
      income: fmt(income),
      fixed: fmt(fixed),
      variable: fmt(variable),
      committed: {
        installments: c.parcelas.toFixed(2),
        pending: c.pendentes.toFixed(2),
        planned: committedPlanned.toFixed(2),
        realized: committedRealized?.toFixed(2) ?? null,
        percent: percentual(committedRealized, committedPlanned),
      },
      reserve: {
        goal: plano.reserveGoalId ? (infoObjetivo.get(plano.reserveGoalId) ?? null) : null,
        planned: reservePlanned.toFixed(2),
        realized: reserveRealized?.toFixed(2) ?? null,
        percent: percentual(reserveRealized, reservePlanned),
      },
      goals: { lines: goalLines, planned: goalsPlanned.toFixed(2), realized: goalsRealized?.toFixed(2) ?? null, percent: percentual(goalsRealized, goalsPlanned) },
      projects: {
        items: proj.map((p) => ({ projectId: p.projectId, name: p.name, payment: p.payment, amount: p.amount.toFixed(2), installment: p.installment })),
        planned: projectsPlanned.toFixed(2),
      },
      slack: {
        planned: slackPlanned.toFixed(2),
        realized: slackRealized?.toFixed(2) ?? null,
        negative: slackPlanned.lt(0),
        realizedNegative: slackRealized ? slackRealized.lt(0) : false,
        // A folga que os Projetos de compra usam quando o plano está ativo
        forProjects: folgaParaProjetos({ receitas: income.planned, fixas: fixed.planned, variaveis: variable.planned, reserva: reservePlanned, objetivos: goalsPlanned }).toFixed(2),
      },
    };
  });

  return { ...serializarPlano(plano), months };
}

export const serializarPlano = (p: PeriodPlan) => ({
  id: p.id,
  period: p.period,
  startMonth: p.startMonth,
  monthList: mesesDoPlano(p),
  label: p.period === "MONTHLY" ? nomeDoMes(p.startMonth) : `${nomeDoMes(p.startMonth)} a ${nomeDoMes(somarMeses(p.startMonth, 2))}`,
  status: p.status,
  reserveGoalId: p.reserveGoalId,
  activatedAt: p.activatedAt?.toISOString() ?? null,
  closedAt: p.closedAt?.toISOString() ?? null,
  createdAt: p.createdAt.toISOString(),
});
