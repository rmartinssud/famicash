import express, { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import rateLimit from "express-rate-limit";
import { Prisma, type GroceryItem, type GroceryList } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { requireAuth } from "../middleware/requireAuth.js";
import { withHousehold, scope, bloqueiaSomenteLeitura } from "../middleware/household.js";
import { validateBody, validateQuery } from "../middleware/validate.js";
import { valorPositivo, dataSchema, ZERO, partesLocais } from "../lib/money.js";
import { consumirMensagemIA, LimiteDoPlano } from "../services/planos.js";
import { provedorIA } from "../services/whatsapp/ia.js";
import { mesDaFatura } from "../services/cartoes.js";

// ─────────────────────────────────────────────
// Compras de mercado: lista compartilhada da família, usada ao vivo no supermercado.
// - Todo mundo do espaço vê a mesma lista; VIEWER só vê.
// - Os celulares sincronizam por polling (GET /:id a cada ~5 s com a tela aberta).
// - Total = soma(preço × quantidade). Meta opcional: aviso em 80% e em 100%.
// - Leitura por foto (POST /read-photo): a imagem chega no corpo, vai para a IA e é DESCARTADA
//   (nunca grava em disco nem no banco). Conta 1 mensagem de IA do plano, como o WhatsApp.
// - Finalizar fecha a lista (fica no histórico) e pode criar UMA despesa com o total.
// ─────────────────────────────────────────────

export const groceryListsRouter = Router();
groceryListsRouter.use(requireAuth, withHousehold, bloqueiaSomenteLeitura);

type Pessoa = { id: string; name: string } | null;
type ItemCompleto = GroceryItem & { createdBy: Pessoa };
type ListaCompleta = GroceryList & { items: ItemCompleto[]; createdBy: Pessoa };

const pessoa = { select: { id: true, name: true } } as const;
const incluir = { createdBy: pessoa, items: { include: { createdBy: pessoa }, orderBy: { createdAt: "asc" } } } as const;

const totalDoItem = (i: GroceryItem) => i.price.times(i.quantity).toDecimalPlaces(2);
export const totalDaLista = (itens: GroceryItem[]) => itens.reduce((s, i) => s.plus(totalDoItem(i)), ZERO);

// Situação da meta: "ok" (abaixo de 80%), "perto" (80% ou mais) ou "estourou" (100% ou mais)
export function situacaoDaMeta(total: Prisma.Decimal, meta: Prisma.Decimal | null) {
  if (!meta || meta.lte(0)) return { percent: null, level: null };
  const percent = Math.floor(total.div(meta).times(100).toNumber());
  return { percent, level: percent >= 100 ? "estourou" : percent >= 80 ? "perto" : "ok" };
}

const qtd = (q: Prisma.Decimal) => q.toDecimalPlaces(3).toString();

function serializar(l: ListaCompleta) {
  const total = totalDaLista(l.items);
  return {
    id: l.id,
    name: l.name,
    status: l.status,
    budget: l.budget?.toFixed(2) ?? null,
    total: total.toFixed(2),
    ...situacaoDaMeta(total, l.budget),
    itemCount: l.items.length,
    createdBy: l.createdBy,
    finishedAt: l.finishedAt?.toISOString() ?? null,
    transactionId: l.transactionId,
    createdAt: l.createdAt.toISOString(),
    updatedAt: l.updatedAt.toISOString(),
    items: l.items.map((i) => ({
      id: i.id,
      name: i.name,
      price: i.price.toFixed(2),
      quantity: qtd(i.quantity),
      unit: i.unit,
      checked: i.checked,
      total: totalDoItem(i).toFixed(2),
      createdBy: i.createdBy,
      createdAt: i.createdAt.toISOString(),
      updatedAt: i.updatedAt.toISOString(),
    })),
  };
}

async function buscar(req: Request) {
  return prisma.groceryList.findFirst({ where: { id: String(req.params.id), ...scope(req) }, include: incluir });
}

// Lista ativa do espaço, para alterar. Finalizada: 409.
async function listaAtiva(req: Request, res: Response) {
  const l = await prisma.groceryList.findFirst({ where: { id: String(req.params.id), ...scope(req) } });
  if (!l) {
    res.status(404).json({ error: "Lista não encontrada." });
    return null;
  }
  if (l.status !== "ACTIVE") {
    res.status(409).json({ error: "Esta compra já foi finalizada." });
    return null;
  }
  return l;
}

// Marca a lista como alterada (o polling dos outros celulares usa updatedAt) e devolve a versão nova
async function tocarEDevolver(req: Request, res: Response, status = 200) {
  await prisma.groceryList.update({ where: { id: String(req.params.id) }, data: { updatedAt: new Date() } });
  res.status(status).json(serializar((await buscar(req))!));
}

// Quantidade: até 3 casas (kg), de 0,001 a 9999
const quantidade = z
  .union([z.string().trim(), z.number()])
  .transform((v) => String(v).replace(",", "."))
  .refine((v) => /^\d{1,4}(\.\d{1,3})?$/.test(v) && Number(v) > 0, "Use uma quantidade maior que zero (até 3 casas, ex.: 1,250).")
  .transform((v) => new Prisma.Decimal(v));

const nomeLista = z.string().trim().min(1, "Dê um nome para a lista.").max(60);
const meta = valorPositivo.nullable();

const filtro = z.object({ status: z.enum(["ACTIVE", "FINISHED"]).default("ACTIVE") });

// GET /api/grocery-lists?status=ACTIVE|FINISHED → listas (sem os itens), mais novas primeiro
groceryListsRouter.get("/", validateQuery(filtro), async (req, res) => {
  const { status } = res.locals.query as z.infer<typeof filtro>;
  const listas = await prisma.groceryList.findMany({
    where: { ...scope(req), status },
    include: incluir,
    orderBy: status === "FINISHED" ? { finishedAt: "desc" } : { createdAt: "desc" },
    take: 50,
  });
  res.json({ lists: listas.map((l) => ({ ...serializar(l), items: undefined })) });
});

// "Mercado 29/12"
function nomePadrao() {
  const { mes, dia } = partesLocais(new Date());
  return `Mercado ${String(dia).padStart(2, "0")}/${mes.slice(5, 7)}`;
}

// POST /api/grocery-lists { name?, budget? } → nova lista ativa
groceryListsRouter.post("/", validateBody(z.object({ name: nomeLista.optional(), budget: meta.optional() })), async (req, res) => {
  const d = req.body as { name?: string; budget?: Prisma.Decimal | null };
  const l = await prisma.groceryList.create({
    data: { ...scope(req), name: d.name || nomePadrao(), budget: d.budget ?? null, createdById: req.user!.id },
    include: incluir,
  });
  res.status(201).json(serializar(l));
});

// ── Leitura por foto (antes das rotas /:id) ───

// Limite por pessoa, além da cota mensal de IA do plano: evita rajadas (ex.: botão travado)
const limitadorFoto = rateLimit({
  windowMs: 60 * 1000,
  limit: 15,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.id ?? "anonimo",
  message: { error: "Muitas fotos em seguida. Espere um minuto e tente de novo." },
});

const LIMITE_FOTO = 6 * 1024 * 1024; // o app manda ~1024 px em JPEG (bem menos de 1 MB)
const lerFoto = express.raw({ type: () => true, limit: LIMITE_FOTO });
const TIPOS_FOTO = ["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"];

function corpoDaFoto(req: Request, res: Response, next: NextFunction) {
  if (Number(req.header("content-length") ?? 0) > LIMITE_FOTO) return res.status(413).json({ error: "Foto grande demais." });
  lerFoto(req, res, (err?: unknown) => {
    if (err) return res.status((err as { status?: number }).status === 413 ? 413 : 400).json({ error: "Não foi possível ler a foto." });
    next();
  });
}

// POST /api/grocery-lists/read-photo (corpo = a imagem; Content-Type image/jpeg) → { name, price, unit }
// Montado em app.ts antes do express.json(). A foto fica só na memória desta requisição.
export const groceryPhotoRouter = Router();
groceryPhotoRouter.post("/", requireAuth, withHousehold, bloqueiaSomenteLeitura, limitadorFoto, corpoDaFoto, async (req, res, next) => {
  try {
    const mime = (req.header("content-type") ?? "").split(";")[0].trim().toLowerCase();
    const foto = Buffer.isBuffer(req.body) ? (req.body as Buffer) : null;
    if (!foto?.length || !TIPOS_FOTO.includes(mime)) return res.status(400).json({ error: "Envie uma foto (JPG, PNG, WEBP ou HEIC)." });

    const ia = provedorIA();
    if (!ia?.lerEtiqueta) return res.status(503).json({ error: "A leitura por foto não está disponível agora. Digite o nome e o preço." });

    const uso = await consumirMensagemIA(scope(req).householdId);
    if (!uso.ok) {
      throw new LimiteDoPlano(`As leituras de IA deste mês acabaram no plano ${uso.plano.nome} (${uso.plano.mensagensIA} por mês). Digite o nome e o preço, ou veja outro plano em Meu plano.`);
    }

    try {
      const lido = await ia.lerEtiqueta(foto, mime);
      res.json({ name: lido.nome, price: lido.preco, unit: lido.unidade });
    } catch (e) {
      console.error("Compras de mercado: falha ao ler a foto", e instanceof Error ? e.message : e);
      res.status(502).json({ error: "Não consegui ler a foto. Tente outra foto ou digite o nome e o preço." });
    } finally {
      foto.fill(0); // descarta o conteúdo da foto (nada é gravado)
      req.body = undefined;
    }
  } catch (e) {
    next(e);
  }
});

// ── Uma lista ─────────────────────────────────

// GET /api/grocery-lists/:id → a lista com os itens (o app chama a cada ~5 s com a tela aberta)
groceryListsRouter.get("/:id", async (req, res) => {
  const l = await buscar(req);
  if (!l) return res.status(404).json({ error: "Lista não encontrada." });
  res.json(serializar(l));
});

// PATCH /api/grocery-lists/:id { name?, budget? } (budget null = sem meta)
groceryListsRouter.patch("/:id", validateBody(z.object({ name: nomeLista.optional(), budget: meta.optional() })), async (req, res) => {
  if (!(await listaAtiva(req, res))) return;
  const d = req.body as { name?: string; budget?: Prisma.Decimal | null };
  await prisma.groceryList.update({
    where: { id: String(req.params.id) },
    data: { ...(d.name !== undefined ? { name: d.name } : {}), ...(d.budget !== undefined ? { budget: d.budget } : {}) },
  });
  res.json(serializar((await buscar(req))!));
});

// DELETE /api/grocery-lists/:id → apaga a lista (a despesa criada ao finalizar continua)
groceryListsRouter.delete("/:id", async (req, res) => {
  const r = await prisma.groceryList.deleteMany({ where: { id: String(req.params.id), ...scope(req) } });
  if (!r.count) return res.status(404).json({ error: "Lista não encontrada." });
  res.status(204).end();
});

// ── Itens ─────────────────────────────────────

const unidade = z.string().trim().max(20).nullable().optional();
const novoItem = z.object({
  name: z.string().trim().min(1, "Dê um nome para o item.").max(80),
  price: valorPositivo,
  quantity: quantidade.default(new Prisma.Decimal(1)),
  unit: unidade,
});
const edicaoItem = z.object({
  name: z.string().trim().min(1, "Dê um nome para o item.").max(80).optional(),
  price: valorPositivo.optional(),
  quantity: quantidade.optional(),
  unit: unidade,
  checked: z.boolean().optional(),
});

const MAX_ITENS = 300;

// POST /api/grocery-lists/:id/items { name, price, quantity?, unit? } → devolve a lista inteira
groceryListsRouter.post("/:id/items", validateBody(novoItem), async (req, res) => {
  const l = await listaAtiva(req, res);
  if (!l) return;
  if ((await prisma.groceryItem.count({ where: { listId: l.id } })) >= MAX_ITENS) return res.status(400).json({ error: `Até ${MAX_ITENS} itens por lista.` });
  const d = req.body as z.infer<typeof novoItem>;
  await prisma.groceryItem.create({ data: { listId: l.id, name: d.name, price: d.price, quantity: d.quantity, unit: d.unit || null, createdById: req.user!.id } });
  await tocarEDevolver(req, res, 201);
});

// PATCH /api/grocery-lists/:id/items/:itemId → muda nome, preço (sempre o último), quantidade, unidade ou marcado
groceryListsRouter.patch("/:id/items/:itemId", validateBody(edicaoItem), async (req, res) => {
  const l = await listaAtiva(req, res);
  if (!l) return;
  const d = req.body as z.infer<typeof edicaoItem>;
  const r = await prisma.groceryItem.updateMany({
    where: { id: String(req.params.itemId), listId: l.id },
    data: {
      ...(d.name !== undefined ? { name: d.name } : {}),
      ...(d.price !== undefined ? { price: d.price } : {}),
      ...(d.quantity !== undefined ? { quantity: d.quantity } : {}),
      ...(d.unit !== undefined ? { unit: d.unit || null } : {}),
      ...(d.checked !== undefined ? { checked: d.checked } : {}),
    },
  });
  if (!r.count) return res.status(404).json({ error: "Item não encontrado." });
  await tocarEDevolver(req, res);
});

// DELETE /api/grocery-lists/:id/items/:itemId → devolve a lista sem o item
groceryListsRouter.delete("/:id/items/:itemId", async (req, res) => {
  const l = await listaAtiva(req, res);
  if (!l) return;
  const r = await prisma.groceryItem.deleteMany({ where: { id: String(req.params.itemId), listId: l.id } });
  if (!r.count) return res.status(404).json({ error: "Item não encontrado." });
  await tocarEDevolver(req, res);
});

// ── Finalizar ─────────────────────────────────

const finalizar = z.object({
  // Sem "expense": só fecha a lista. Com: cria uma despesa com o total (conta/carteira ou cartão).
  expense: z
    .object({
      accountId: z.string().min(1, "Escolha a conta ou o cartão."),
      categoryId: z.string().min(1).nullable().optional(),
      date: dataSchema,
      description: z.string().trim().min(1).max(120).optional(),
    })
    .nullable()
    .optional(),
});

// POST /api/grocery-lists/:id/finish { expense? } → fecha a lista (fica no histórico)
groceryListsRouter.post("/:id/finish", validateBody(finalizar), async (req, res) => {
  const l = await listaAtiva(req, res);
  if (!l) return;
  const { expense } = req.body as z.infer<typeof finalizar>;
  const itens = await prisma.groceryItem.findMany({ where: { listId: l.id } });
  const total = totalDaLista(itens);

  let despesa: Prisma.TransactionUncheckedCreateInput | null = null;
  if (expense) {
    if (total.lte(0)) return res.status(400).json({ error: "A lista está vazia: não há despesa para lançar." });
    const conta = await prisma.financialAccount.findFirst({ where: { id: expense.accountId, ...scope(req) } });
    if (!conta) return res.status(404).json({ error: "Conta não encontrada." });
    if (conta.archivedAt) return res.status(400).json({ error: "Esta conta está arquivada." });
    if (expense.categoryId) {
      const c = await prisma.category.findFirst({ where: { id: expense.categoryId, ...scope(req) } });
      if (!c) return res.status(404).json({ error: "Categoria não encontrada." });
      if (c.type !== "EXPENSE") return res.status(400).json({ error: "Use uma categoria de despesa." });
    }
    despesa = {
      ...scope(req),
      createdById: req.user!.id,
      type: "EXPENSE",
      accountId: conta.id,
      categoryId: expense.categoryId ?? null,
      amount: total,
      description: expense.description || l.name,
      date: expense.date,
      status: "CONFIRMED",
      notes: `Compras de mercado: ${itens.length} ${itens.length === 1 ? "item" : "itens"}.`,
    };
    // Cartão: compra à vista na fatura certa (mesma regra da "Despesa cartão")
    if (conta.type === "CREDIT_CARD") {
      if (!conta.closingDay || !conta.dueDay) return res.status(400).json({ error: "Cadastre o dia de fechamento e de vencimento do cartão antes de lançar compras." });
      despesa.invoiceMonth = mesDaFatura(expense.date, { closingDay: conta.closingDay, dueDay: conta.dueDay });
      despesa.purchaseId = randomUUID();
    }
  }

  await prisma.$transaction(async (tx) => {
    const t = despesa ? await tx.transaction.create({ data: despesa }) : null;
    await tx.groceryList.update({ where: { id: l.id }, data: { status: "FINISHED", finishedAt: new Date(), transactionId: t?.id ?? null } });
  });
  res.json(serializar((await buscar(req))!));
});
