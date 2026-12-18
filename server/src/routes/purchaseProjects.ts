import { Router, type Request } from "express";
import { z } from "zod";
import type { Prisma, PurchaseProject, PurchaseProjectItem } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { requireAuth } from "../middleware/requireAuth.js";
import { withHousehold, scope, bloqueiaSomenteLeitura } from "../middleware/household.js";
import { validateQuery, validateBody } from "../middleware/validate.js";
import { exigirLimite } from "../services/planos.js";
import { valorPositivo, mesAtual } from "../lib/money.js";
import { MAX_PARCELAS, TETO_PADRAO } from "../services/projetosCompra.js";
import { calcularPlanoDoEspaco, totalDoProjeto } from "../services/planoCompras.js";

export const purchaseProjectsRouter = Router();

// Projetos de compra do espaço ativo. VIEWER só lê.
purchaseProjectsRouter.use(requireAuth, withHousehold, bloqueiaSomenteLeitura);

type ComItens = PurchaseProject & { items: PurchaseProjectItem[] };
const incluir = { items: { orderBy: { position: "asc" } } } as const;

const serializar = (p: ComItens) => ({
  id: p.id,
  name: p.name,
  description: p.description,
  position: p.position,
  urgent: p.urgent,
  payment: p.payment,
  installments: p.payment === "INSTALLMENTS" ? p.installments : 1,
  status: p.status,
  estimatedAmount: p.estimatedAmount?.toFixed(2) ?? null,
  total: totalDoProjeto(p).toFixed(2),
  items: p.items.map((i) => ({
    id: i.id,
    name: i.name,
    quantity: i.quantity,
    unitPrice: i.unitPrice.toFixed(2),
    total: i.unitPrice.times(i.quantity).toFixed(2),
  })),
  purchasedAt: p.purchasedAt?.toISOString() ?? null,
  createdAt: p.createdAt.toISOString(),
});

async function buscar(req: Request) {
  return prisma.purchaseProject.findFirst({ where: { id: String(req.params.id), ...scope(req) }, include: incluir });
}

const item = z.object({
  name: z.string().trim().min(1, "Dê um nome para o item.").max(80),
  quantity: z.coerce.number().int("Use um número inteiro.").min(1, "De 1 a 999.").max(999, "De 1 a 999.").default(1),
  unitPrice: valorPositivo,
});

const projetoSchema = z
  .object({
    name: z.string().trim().min(1, "Dê um nome para o projeto.").max(60),
    description: z.string().trim().max(500).nullable().default(null),
    urgent: z.boolean().default(false),
    payment: z.enum(["CASH", "INSTALLMENTS"], { error: "Use CASH (à vista) ou INSTALLMENTS (parcelado)." }).default("CASH"),
    installments: z.coerce.number().int().min(1, `De 1 a ${MAX_PARCELAS} parcelas.`).max(MAX_PARCELAS, `De 1 a ${MAX_PARCELAS} parcelas.`).default(1),
    estimatedAmount: valorPositivo.nullable().default(null),
    items: z.array(item).max(50, "Até 50 itens.").default([]),
  })
  .superRefine((d, ctx) => {
    if (!d.items.length && !d.estimatedAmount) {
      ctx.addIssue({ code: "custom", path: ["estimatedAmount"], message: "Adicione itens ou informe um valor estimado." });
    }
  });
type DadosProjeto = z.infer<typeof projetoSchema>;

const campos = (d: DadosProjeto) => ({
  name: d.name,
  description: d.description || null,
  urgent: d.urgent,
  payment: d.payment,
  installments: d.payment === "INSTALLMENTS" ? d.installments : 1,
  // Com itens o total vem deles; o estimado só vale sem itens
  estimatedAmount: d.items.length ? null : d.estimatedAmount,
});

const itensParaCriar = (d: DadosProjeto) => d.items.map((i, position) => ({ name: i.name, quantity: i.quantity, unitPrice: i.unitPrice, position }));

async function proximaPosicao(householdId: string, tx: Prisma.TransactionClient = prisma) {
  const r = await tx.purchaseProject.aggregate({ where: { householdId, status: "PLANNED" }, _max: { position: true } });
  return (r._max.position ?? -1) + 1;
}

// ── Configurações (teto da parcela e reserva de emergência) ──

async function configuracoes(householdId: string) {
  const c = await prisma.purchasePlanSettings.findUnique({ where: { householdId }, include: { emergencyGoal: true } });
  return {
    ceilingPercent: c?.ceilingPercent ?? TETO_PADRAO,
    emergencyGoal: c?.emergencyGoal ? { id: c.emergencyGoal.id, name: c.emergencyGoal.name, status: c.emergencyGoal.status } : null,
  };
}

// GET /api/purchase-projects/settings
purchaseProjectsRouter.get("/settings", async (req, res) => {
  res.json(await configuracoes(scope(req).householdId));
});

const configSchema = z.object({
  ceilingPercent: z.coerce.number().int("Use um número inteiro.").min(5, "De 5% a 100%.").max(100, "De 5% a 100%."),
  emergencyGoalId: z.string().min(1).nullable().default(null),
});

// PUT /api/purchase-projects/settings {ceilingPercent, emergencyGoalId}
purchaseProjectsRouter.put("/settings", validateBody(configSchema), async (req, res) => {
  const d = req.body as z.infer<typeof configSchema>;
  const { householdId } = scope(req);
  if (d.emergencyGoalId) {
    const g = await prisma.goal.findFirst({ where: { id: d.emergencyGoalId, householdId } });
    if (!g) return res.status(400).json({ error: "Dados inválidos.", detalhes: { emergencyGoalId: ["Objetivo não encontrado."] } });
  }
  await prisma.purchasePlanSettings.upsert({
    where: { householdId },
    create: { householdId, ceilingPercent: d.ceilingPercent, emergencyGoalId: d.emergencyGoalId },
    update: { ceilingPercent: d.ceilingPercent, emergencyGoalId: d.emergencyGoalId },
  });
  res.json(await configuracoes(householdId));
});

// GET /api/purchase-projects/plan → folga base, os 12 meses e o melhor mês de cada projeto planejado
purchaseProjectsRouter.get("/plan", async (req, res) => {
  const { householdId } = scope(req);
  const [plano, settings] = await Promise.all([calcularPlanoDoEspaco(householdId, mesAtual()), configuracoes(householdId)]);
  res.json({ ...plano, settings });
});

// ── Lista e CRUD ──

const filtroLista = z.object({ status: z.enum(["PLANNED", "PURCHASED", "ARCHIVED"]).optional() });

// GET /api/purchase-projects?status=PLANNED → projetos (planejados em ordem de prioridade) + contagem por situação
purchaseProjectsRouter.get("/", validateQuery(filtroLista), async (req, res) => {
  const f = res.locals.query as z.infer<typeof filtroLista>;
  const { householdId } = scope(req);
  const contagem = await prisma.purchaseProject.groupBy({ by: ["status"], where: { householdId }, _count: { _all: true } });
  const counts = { PLANNED: 0, PURCHASED: 0, ARCHIVED: 0 };
  for (const c of contagem) counts[c.status] = c._count._all;
  const lista = await prisma.purchaseProject.findMany({
    where: { householdId, ...(f.status ? { status: f.status } : {}) },
    include: incluir,
    orderBy: f.status === "PLANNED" || !f.status ? [{ status: "asc" }, { position: "asc" }, { createdAt: "asc" }] : [{ updatedAt: "desc" }],
  });
  res.json({ counts, projects: lista.map(serializar) });
});

const reordenarSchema = z.object({ ids: z.array(z.string().min(1)).min(1, "Envie a ordem dos projetos.").max(500) });

// POST /api/purchase-projects/reorder {ids} → nova prioridade dos planejados (o primeiro é o mais importante)
purchaseProjectsRouter.post("/reorder", validateBody(reordenarSchema), async (req, res) => {
  const { ids } = req.body as z.infer<typeof reordenarSchema>;
  const { householdId } = scope(req);
  const planejados = await prisma.purchaseProject.findMany({ where: { householdId, status: "PLANNED" }, select: { id: true } });
  const conjunto = new Set(planejados.map((p) => p.id));
  if (new Set(ids).size !== ids.length || ids.length !== conjunto.size || ids.some((id) => !conjunto.has(id))) {
    return res.status(400).json({ error: "Envie todos os projetos planejados, cada um uma vez." });
  }
  await prisma.$transaction(ids.map((id, position) => prisma.purchaseProject.update({ where: { id }, data: { position } })));
  const lista = await prisma.purchaseProject.findMany({ where: { householdId, status: "PLANNED" }, include: incluir, orderBy: { position: "asc" } });
  res.json({ projects: lista.map(serializar) });
});

// GET /api/purchase-projects/:id
purchaseProjectsRouter.get("/:id", async (req, res) => {
  const p = await buscar(req);
  if (!p) return res.status(404).json({ error: "Projeto não encontrado." });
  res.json(serializar(p));
});

// POST /api/purchase-projects → cria um projeto planejado (vai para o fim da fila)
purchaseProjectsRouter.post("/", validateBody(projetoSchema), async (req, res) => {
  const d = req.body as DadosProjeto;
  const { householdId } = scope(req);
  await exigirLimite(householdId, "projetos");
  const criado = await prisma.$transaction(async (tx) =>
    tx.purchaseProject.create({
      data: { householdId, ...campos(d), position: await proximaPosicao(householdId, tx), items: { create: itensParaCriar(d) } },
      include: incluir,
    }),
  );
  res.status(201).json(serializar(criado));
});

// PUT /api/purchase-projects/:id → altera (os itens enviados substituem os anteriores)
purchaseProjectsRouter.put("/:id", validateBody(projetoSchema), async (req, res) => {
  const d = req.body as DadosProjeto;
  const atual = await buscar(req);
  if (!atual) return res.status(404).json({ error: "Projeto não encontrado." });
  const salvo = await prisma.$transaction(async (tx) => {
    await tx.purchaseProjectItem.deleteMany({ where: { projectId: atual.id } });
    return tx.purchaseProject.update({ where: { id: atual.id }, data: { ...campos(d), items: { create: itensParaCriar(d) } }, include: incluir });
  });
  res.json(serializar(salvo));
});

const situacaoSchema = z.object({ status: z.enum(["PLANNED", "PURCHASED", "ARCHIVED"], { error: "Use PLANNED, PURCHASED ou ARCHIVED." }) });

// POST /api/purchase-projects/:id/status {status} → marcar como comprado, arquivar ou voltar a planejar.
// Marcar como comprado só muda a situação: NÃO cria lançamento.
purchaseProjectsRouter.post("/:id/status", validateBody(situacaoSchema), async (req, res) => {
  const { status } = req.body as z.infer<typeof situacaoSchema>;
  const atual = await buscar(req);
  if (!atual) return res.status(404).json({ error: "Projeto não encontrado." });
  if (status === atual.status) return res.json(serializar(atual));
  const { householdId } = scope(req);
  if (status === "PLANNED") await exigirLimite(householdId, "projetos");
  const salvo = await prisma.purchaseProject.update({
    where: { id: atual.id },
    data: {
      status,
      purchasedAt: status === "PURCHASED" ? new Date() : status === "PLANNED" ? null : atual.purchasedAt,
      // Voltou a planejar: entra no fim da fila
      ...(status === "PLANNED" ? { position: await proximaPosicao(householdId) } : {}),
    },
    include: incluir,
  });
  res.json(serializar(salvo));
});

// DELETE /api/purchase-projects/:id
purchaseProjectsRouter.delete("/:id", async (req, res) => {
  const atual = await buscar(req);
  if (!atual) return res.status(404).json({ error: "Projeto não encontrado." });
  await prisma.purchaseProject.delete({ where: { id: atual.id } });
  res.status(204).end();
});

