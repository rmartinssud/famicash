import { Router, type Request } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { requireAuth } from "../middleware/requireAuth.js";
import { withHousehold, scope, bloqueiaSomenteLeitura } from "../middleware/household.js";
import { validateBody } from "../middleware/validate.js";
import { mesSchema, mesAtual, somarMeses, valorNaoNegativo } from "../lib/money.js";
import { exigirLimite, exigirPlanejamentoTrimestral, planoDoEspaco } from "../services/planos.js";
import { nomeDoMes } from "../services/projetosCompra.js";
import {
  comReservaEmTodosOsMeses,
  detalharPlano,
  gerarSugestao,
  mesesDoPlano,
  projetosPorMes,
  serializarPlano,
  type LinhaNova,
} from "../services/planejamento.js";

export const periodPlansRouter = Router();

// Planejamento do mês e do trimestre do espaço ativo. VIEWER só lê.
periodPlansRouter.use(requireAuth, withHousehold, bloqueiaSomenteLeitura);

const incluir = { lines: { orderBy: [{ month: "asc" as const }, { kind: "asc" as const }] } };
const MESES_A_FRENTE = 12;

class Recusa extends Error {
  constructor(
    msg: string,
    readonly status = 400,
    readonly detalhes?: Record<string, string[]>,
  ) {
    super(msg);
  }
}

async function buscar(req: Request) {
  return prisma.periodPlan.findFirst({ where: { id: String(req.params.id), ...scope(req) }, include: incluir });
}

// Reserva padrão: o objetivo de reserva escolhido nos Projetos de compra (se estiver ativo)
async function reservaPadrao(householdId: string) {
  const c = await prisma.purchasePlanSettings.findUnique({ where: { householdId }, include: { emergencyGoal: true } });
  return c?.emergencyGoal?.status === "ACTIVE" ? c.emergencyGoal.id : null;
}

async function salvarLinhas(planId: string, linhas: LinhaNova[], tx: Pick<typeof prisma, "periodPlanLine"> = prisma) {
  await tx.periodPlanLine.deleteMany({ where: { planId } });
  if (linhas.length) await tx.periodPlanLine.createMany({ data: linhas.map((l) => ({ planId, ...l })) });
}

// GET /api/period-plans → planejamentos (mais novos primeiro) com a folga prevista de cada mês + regras do plano
periodPlansRouter.get("/", async (req, res) => {
  const { householdId } = scope(req);
  const [lista, { plano }] = await Promise.all([
    prisma.periodPlan.findMany({ where: { householdId }, include: incluir, orderBy: [{ startMonth: "desc" }, { createdAt: "desc" }], take: 24 }),
    planoDoEspaco(householdId),
  ]);
  const cache = { projetos: lista.length ? await projetosPorMes(householdId) : undefined };
  const plans = [];
  for (const p of lista) {
    const d = await detalharPlano(p, cache);
    plans.push({ ...serializarPlano(p), slack: d.months.map((m) => ({ month: m.month, label: m.label, planned: m.slack.planned, realized: m.slack.realized, negative: m.slack.negative })) });
  }
  res.json({
    plans,
    currentMonth: mesAtual(),
    limits: { activeLimit: plano.planejamentos, quarterly: plano.planejamentoTrimestral, planName: plano.nome },
  });
});

// GET /api/period-plans/current?month=AAAA-MM → o mês pedido (padrão: o atual) do planejamento ativo
// que o cobre (cartão do Início), ou {plan: null, month}
periodPlansRouter.get("/current", async (req, res) => {
  const { householdId } = scope(req);
  const pedido = mesSchema.safeParse(req.query.month);
  if (req.query.month !== undefined && !pedido.success) return res.status(400).json({ error: "Dados inválidos.", detalhes: { month: ["Use o formato AAAA-MM."] } });
  const mes = pedido.success ? pedido.data : mesAtual();
  const ativos = await prisma.periodPlan.findMany({ where: { householdId, status: "ACTIVE", startMonth: { gte: somarMeses(mes, -2), lte: mes } }, include: incluir });
  const p = ativos.find((a) => mesesDoPlano(a).includes(mes));
  if (!p) return res.json({ plan: null, month: { month: mes } });
  const d = await detalharPlano(p);
  const m = d.months.find((x) => x.month === mes)!;
  const gastoPrevisto = [m.fixed.planned, m.variable.planned, m.committed.planned].reduce((s, v) => s + Number(v), 0);
  const gastoReal = [m.fixed.realized, m.variable.realized, m.committed.realized].reduce((s, v) => s + Number(v ?? 0), 0);
  res.json({
    plan: serializarPlano(p),
    month: { month: m.month, label: m.label, state: m.state, income: { planned: m.income.planned, realized: m.income.realized }, expenses: { planned: gastoPrevisto.toFixed(2), realized: m.state === "FUTURE" ? null : gastoReal.toFixed(2) }, slack: m.slack },
  });
});

const criarSchema = z.object({
  period: z.enum(["MONTHLY", "QUARTERLY"], { error: "Use MONTHLY (mensal) ou QUARTERLY (trimestral)." }).default("MONTHLY"),
  startMonth: mesSchema,
  suggest: z.boolean().default(false),
});

// POST /api/period-plans {period, startMonth, suggest?} → cria um rascunho (com a reserva em todos os meses)
periodPlansRouter.post("/", validateBody(criarSchema), async (req, res) => {
  const d = req.body as z.infer<typeof criarSchema>;
  const { householdId } = scope(req);
  const hoje = mesAtual();
  if (d.startMonth < hoje || d.startMonth > somarMeses(hoje, MESES_A_FRENTE)) {
    return res.status(400).json({ error: "Dados inválidos.", detalhes: { startMonth: [`Escolha um mês de ${nomeDoMes(hoje)} a ${nomeDoMes(somarMeses(hoje, MESES_A_FRENTE))}.`] } });
  }
  if (d.period === "QUARTERLY") await exigirPlanejamentoTrimestral(householdId);
  const reserveGoalId = await reservaPadrao(householdId);
  const base = { startMonth: d.startMonth, period: d.period, reserveGoalId };
  const linhas = comReservaEmTodosOsMeses(base, d.suggest ? await gerarSugestao(householdId, base) : []);
  const criado = await prisma.$transaction(async (tx) => {
    const p = await tx.periodPlan.create({ data: { householdId, ...base } });
    await salvarLinhas(p.id, linhas, tx);
    return tx.periodPlan.findUniqueOrThrow({ where: { id: p.id }, include: incluir });
  });
  res.status(201).json(await detalharPlano(criado));
});

// GET /api/period-plans/:id → detalhe: linhas, automáticas, previsto × realizado e folga de cada mês
periodPlansRouter.get("/:id", async (req, res) => {
  const p = await buscar(req);
  if (!p) return res.status(404).json({ error: "Planejamento não encontrado." });
  res.json(await detalharPlano(p));
});

const linhaSchema = z.object({
  month: mesSchema,
  kind: z.enum(["INCOME", "FIXED", "VARIABLE", "RESERVE", "GOAL"], { error: "Tipo de linha inválido." }),
  categoryId: z.string().min(1).nullable().default(null),
  goalId: z.string().min(1).nullable().default(null),
  amount: valorNaoNegativo,
});
const linhasSchema = z.object({
  reserveGoalId: z.string().min(1).nullable().optional(),
  lines: z.array(linhaSchema).max(600, "Linhas demais."),
});

// PUT /api/period-plans/:id {reserveGoalId?, lines} → substitui as linhas editáveis (rascunho ou ativo)
periodPlansRouter.put("/:id", validateBody(linhasSchema), async (req, res) => {
  const d = req.body as z.infer<typeof linhasSchema>;
  const p = await buscar(req);
  if (!p) return res.status(404).json({ error: "Planejamento não encontrado." });
  if (p.status === "CLOSED") return res.status(409).json({ error: "Este planejamento foi encerrado e não pode mais ser alterado." });
  const { householdId } = scope(req);
  const meses = mesesDoPlano(p);
  const reserveGoalId = d.reserveGoalId === undefined ? p.reserveGoalId : d.reserveGoalId;

  try {
    if (reserveGoalId && !(await prisma.goal.findFirst({ where: { id: reserveGoalId, householdId } }))) throw new Recusa("Objetivo da reserva não encontrado.");
    const [categorias, objetivos] = await Promise.all([
      prisma.category.findMany({ where: { householdId }, select: { id: true, type: true } }),
      prisma.goal.findMany({ where: { householdId, status: "ACTIVE" }, select: { id: true } }),
    ]);
    const tipoCat = new Map(categorias.map((c) => [c.id, c.type]));
    const ativos = new Set(objetivos.map((g) => g.id));
    const vistos = new Set<string>();
    for (const l of d.lines) {
      if (!meses.includes(l.month)) throw new Recusa(`${nomeDoMes(l.month)} não faz parte deste planejamento.`);
      const k = `${l.month}|${l.kind}|${l.categoryId ?? ""}|${l.goalId ?? ""}`;
      if (vistos.has(k)) throw new Recusa(l.kind === "RESERVE" ? `A reserva de ${nomeDoMes(l.month)} aparece duas vezes.` : `Há uma linha repetida em ${nomeDoMes(l.month)}.`);
      vistos.add(k);
      if (l.kind === "INCOME" || l.kind === "FIXED" || l.kind === "VARIABLE") {
        if (l.goalId) throw new Recusa("Linha de categoria não leva objetivo.");
        if (l.categoryId) {
          const tipo = tipoCat.get(l.categoryId);
          if (!tipo) throw new Recusa("Categoria não encontrada.");
          if ((l.kind === "INCOME") !== (tipo === "INCOME")) throw new Recusa(l.kind === "INCOME" ? "Receitas previstas usam categorias de receita." : "Despesas usam categorias de despesa.");
        }
      } else if (l.kind === "GOAL") {
        if (!l.goalId || l.categoryId) throw new Recusa("Escolha o objetivo do aporte.");
        if (!ativos.has(l.goalId)) throw new Recusa("Objetivo não encontrado ou não está ativo.");
        if (l.goalId === reserveGoalId) throw new Recusa("Esse objetivo já é a reserva de emergência: use a linha da reserva.");
      } else if (l.categoryId || l.goalId) {
        throw new Recusa("A linha da reserva não leva categoria nem objetivo.");
      }
    }
    const semReserva = meses.filter((m) => !d.lines.some((l) => l.kind === "RESERVE" && l.month === m));
    if (semReserva.length) {
      throw new Recusa("Dados inválidos.", 400, { lines: [`A reserva de emergência é obrigatória em todos os meses (pode ser R$ 0,00). Falta em ${semReserva.map(nomeDoMes).join(", ")}.`] });
    }
  } catch (e) {
    if (e instanceof Recusa) return res.status(e.status).json({ error: e.message, ...(e.detalhes ? { detalhes: e.detalhes } : {}) });
    throw e;
  }

  const salvo = await prisma.$transaction(async (tx) => {
    await tx.periodPlan.update({ where: { id: p.id }, data: { reserveGoalId } });
    await salvarLinhas(p.id, d.lines, tx);
    return tx.periodPlan.findUniqueOrThrow({ where: { id: p.id }, include: incluir });
  });
  res.json(await detalharPlano(salvo));
});

// POST /api/period-plans/:id/suggest → refaz as linhas pela média dos últimos 3 meses (só rascunho)
periodPlansRouter.post("/:id/suggest", async (req, res) => {
  const p = await buscar(req);
  if (!p) return res.status(404).json({ error: "Planejamento não encontrado." });
  if (p.status !== "DRAFT") return res.status(409).json({ error: "A sugestão só pode ser gerada em um rascunho." });
  const linhas = comReservaEmTodosOsMeses(p, await gerarSugestao(p.householdId, p));
  const salvo = await prisma.$transaction(async (tx) => {
    await salvarLinhas(p.id, linhas, tx);
    return tx.periodPlan.findUniqueOrThrow({ where: { id: p.id }, include: incluir });
  });
  res.json(await detalharPlano(salvo));
});

// POST /api/period-plans/:id/activate → ativa o rascunho (limite do plano e um mês em um só ativo)
periodPlansRouter.post("/:id/activate", async (req, res) => {
  const p = await buscar(req);
  if (!p) return res.status(404).json({ error: "Planejamento não encontrado." });
  if (p.status !== "DRAFT") return res.status(409).json({ error: p.status === "ACTIVE" ? "Este planejamento já está ativo." : "Um planejamento encerrado não pode ser ativado de novo." });
  const { householdId } = scope(req);
  if (p.period === "QUARTERLY") await exigirPlanejamentoTrimestral(householdId);
  const meses = mesesDoPlano(p);
  if (p.lines.filter((l) => l.kind === "RESERVE").length < meses.length) {
    return res.status(400).json({ error: "A reserva de emergência é obrigatória em todos os meses (pode ser R$ 0,00)." });
  }
  try {
    await prisma.$transaction(async (tx) => {
      // Uma ativação por vez no espaço (evita dois planos ativos no mesmo mês)
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${householdId}))`;
      const ativos = await tx.periodPlan.findMany({ where: { householdId, status: "ACTIVE", id: { not: p.id } } });
      const ocupados = meses.filter((m) => ativos.some((a) => mesesDoPlano(a).includes(m)));
      if (ocupados.length) {
        throw new Recusa(`${ocupados.map(nomeDoMes).join(", ")} já ${ocupados.length > 1 ? "estão" : "está"} em outro planejamento ativo. Encerre o outro antes de ativar este.`, 409);
      }
      await exigirLimite(householdId, "planejamentos");
      await tx.periodPlan.update({ where: { id: p.id }, data: { status: "ACTIVE", activatedAt: new Date() } });
    });
  } catch (e) {
    if (e instanceof Recusa) return res.status(e.status).json({ error: e.message });
    throw e;
  }
  res.json(await detalharPlano((await buscar(req))!));
});

// POST /api/period-plans/:id/close → encerra o ativo (fica só para consulta)
periodPlansRouter.post("/:id/close", async (req, res) => {
  const p = await buscar(req);
  if (!p) return res.status(404).json({ error: "Planejamento não encontrado." });
  if (p.status !== "ACTIVE") return res.status(409).json({ error: p.status === "DRAFT" ? "Um rascunho não precisa ser encerrado: você pode excluí-lo." : "Este planejamento já foi encerrado." });
  const salvo = await prisma.periodPlan.update({ where: { id: p.id }, data: { status: "CLOSED", closedAt: new Date() }, include: incluir });
  res.json(await detalharPlano(salvo));
});

// DELETE /api/period-plans/:id
periodPlansRouter.delete("/:id", async (req, res) => {
  const p = await buscar(req);
  if (!p) return res.status(404).json({ error: "Planejamento não encontrado." });
  await prisma.periodPlan.delete({ where: { id: p.id } });
  res.status(204).end();
});
