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
import { consumirMensagemIA, exigirComprasIA, LimiteDoPlano, planoDoEspaco } from "../services/planos.js";
import { provedorIA, type ArquivoIA } from "../services/whatsapp/ia.js";
import { ajusteDaConferencia, ajusteParaBater, atualizarConferencia, compararCupom, itemDoCupom, precoDoItem, totalDosItens, type ResultadoConferencia } from "../services/comprasMercado.js";
import { mesDaFatura } from "../services/cartoes.js";

// ─────────────────────────────────────────────
// Compras de mercado: lista compartilhada da família, usada ao vivo no supermercado.
// - Todo mundo do espaço vê a mesma lista; VIEWER só vê.
// - Os celulares sincronizam por polling (GET /:id a cada ~5 s com a tela aberta).
// - Item planejado: só o nome (sem preço), aparece como "a comprar" e vale 0 no total.
// - Total = soma das linhas; com atacado: qtd >= mínimo ? qtd × atacado : qtd × unitário. Meta: aviso em 80%/100%.
// - Plano Grátis: tudo manual e só quem criou a lista (ou o dono do espaço) edita. Planos pagos (e teste):
//   foto lida pela IA, conferência do cupom e várias pessoas editando a mesma lista.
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

export const totalDaLista = (itens: GroceryItem[]) => totalDosItens(itens);
// Total que vale (tela, meta e despesa): itens + ajuste para bater com o cupom, se aplicado
const totalComAjuste = (l: Pick<GroceryList, "receiptCheck">, itens: GroceryItem[]) => totalDosItens(itens).plus(ajusteDaConferencia(l.receiptCheck));

// Situação da meta: "ok" (abaixo de 80%), "perto" (80% ou mais) ou "estourou" (100% ou mais)
export function situacaoDaMeta(total: Prisma.Decimal, meta: Prisma.Decimal | null) {
  if (!meta || meta.lte(0)) return { percent: null, level: null };
  const percent = Math.floor(total.div(meta).times(100).toNumber());
  return { percent, level: percent >= 100 ? "estourou" : percent >= 80 ? "perto" : "ok" };
}

const qtd = (q: Prisma.Decimal) => q.toDecimalPlaces(3).toString();

// O que quem pediu pode fazer nesta lista (o app mostra cadeado/upsell a partir disso)
type Acesso = { ai: boolean; canEdit: boolean; plan: string };

function serializar(l: ListaCompleta, acesso?: Acesso) {
  const total = totalComAjuste(l, l.items);
  return {
    id: l.id,
    name: l.name,
    status: l.status,
    budget: l.budget?.toFixed(2) ?? null,
    total: total.toFixed(2),
    ...situacaoDaMeta(total, l.budget),
    itemCount: l.items.length,
    pendingCount: l.items.filter((i) => !i.price).length,
    access: acesso,
    // O total da lista é sempre o de agora (inclui itens adicionados depois da conferência)
    receiptCheck: l.receiptCheck ? atualizarConferencia(l.receiptCheck as unknown as ResultadoConferencia, totalDaLista(l.items.filter((i) => i.price))) : null,
    receiptCheckedAt: l.receiptCheckedAt?.toISOString() ?? null,
    createdBy: l.createdBy,
    finishedAt: l.finishedAt?.toISOString() ?? null,
    transactionId: l.transactionId,
    createdAt: l.createdAt.toISOString(),
    updatedAt: l.updatedAt.toISOString(),
    items: l.items.map((i) => {
      const p = precoDoItem(i);
      return {
      id: i.id,
      name: i.name,
      price: i.price?.toFixed(2) ?? null,
      pending: p.pending,
      wholesalePrice: i.wholesalePrice?.toFixed(2) ?? null,
      wholesaleMinQty: i.wholesaleMinQty ? qtd(i.wholesaleMinQty) : null,
      wholesaleApplied: p.wholesaleApplied,
      unitPrice: p.unitPrice?.toFixed(2) ?? null,
      wholesaleHint: p.hint,
      quantity: qtd(i.quantity),
      unit: i.unit,
      checked: i.checked,
      total: p.total.toFixed(2),
      createdBy: i.createdBy,
      createdAt: i.createdAt.toISOString(),
      updatedAt: i.updatedAt.toISOString(),
      };
    }),
  };
}

// Plano Grátis: só quem criou a lista ou o dono do espaço edita (os outros só veem)
async function acessoDe(req: Request, l: Pick<GroceryList, "createdById">): Promise<Acesso> {
  const { plano } = await planoDoEspaco(scope(req).householdId);
  const leitor = req.household?.role === "VIEWER";
  const dono = req.household?.role === "OWNER" || l.createdById === req.user!.id;
  return { plan: plano.id, ai: plano.comprasIA && !leitor, canEdit: !leitor && (plano.comprasIA || dono) };
}

const MSG_SO_CRIADOR = "No plano Grátis, só quem criou a lista edita. Várias pessoas editando a mesma lista: planos pagos (Família e Família+), em Meu plano.";

async function devolver(req: Request, res: Response, status = 200) {
  const l = (await buscar(req))!;
  res.status(status).json(serializar(l, await acessoDe(req, l)));
}

async function buscar(req: Request) {
  return prisma.groceryList.findFirst({ where: { id: String(req.params.id), ...scope(req) }, include: incluir });
}

// Lista do espaço que quem pediu pode editar (403 no Grátis para quem não criou). Finalizada: 409.
async function listaEditavel(req: Request, res: Response) {
  const l = await prisma.groceryList.findFirst({ where: { id: String(req.params.id), ...scope(req) } });
  if (!l) {
    res.status(404).json({ error: "Lista não encontrada." });
    return null;
  }
  if (!(await acessoDe(req, l)).canEdit) {
    res.status(403).json({ error: MSG_SO_CRIADOR, code: "LIMITE_PLANO", upgrade: true });
    return null;
  }
  return l;
}

async function listaAtiva(req: Request, res: Response) {
  const l = await listaEditavel(req, res);
  if (!l) return null;
  if (l.status !== "ACTIVE") {
    res.status(409).json({ error: "Esta compra já foi finalizada." });
    return null;
  }
  return l;
}

// Marca a lista como alterada (o polling dos outros celulares usa updatedAt) e devolve a versão nova
async function tocarEDevolver(req: Request, res: Response, status = 200) {
  await prisma.groceryList.update({ where: { id: String(req.params.id) }, data: { updatedAt: new Date() } });
  await devolver(req, res, status);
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
  res.status(201).json(serializar(l, await acessoDe(req, l)));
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

// POST /api/grocery-lists/read-photo (corpo = a imagem; Content-Type image/jpeg)
// → { name, price, unit, wholesalePrice, wholesaleMinQty }. Só nos planos pagos (403 no Grátis).
// Montado em app.ts antes do express.json(). A foto fica só na memória desta requisição.
export const groceryPhotoRouter = Router();
groceryPhotoRouter.post("/", requireAuth, withHousehold, bloqueiaSomenteLeitura, limitadorFoto, corpoDaFoto, async (req, res, next) => {
  try {
    const mime = (req.header("content-type") ?? "").split(";")[0].trim().toLowerCase();
    const foto = Buffer.isBuffer(req.body) ? (req.body as Buffer) : null;
    if (!foto?.length || !TIPOS_FOTO.includes(mime)) return res.status(400).json({ error: "Envie uma foto (JPG, PNG, WEBP ou HEIC)." });

    await exigirComprasIA(scope(req).householdId);
    const ia = provedorIA();
    if (!ia?.lerEtiqueta) return res.status(503).json({ error: "A leitura por foto não está disponível agora. Digite o nome e o preço." });

    const uso = await consumirMensagemIA(scope(req).householdId);
    if (!uso.ok) {
      throw new LimiteDoPlano(`As leituras de IA deste mês acabaram no plano ${uso.plano.nome} (${uso.plano.mensagensIA} por mês). Digite o nome e o preço, ou veja outro plano em Meu plano.`);
    }

    try {
      const lido = await ia.lerEtiqueta(foto, mime);
      res.json({ name: lido.nome, price: lido.preco, unit: lido.unidade, wholesalePrice: lido.precoAtacado ?? null, wholesaleMinQty: lido.qtdMinAtacado ?? null });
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

// ── Conferência do cupom fiscal (planos pagos) ─
// POST /api/grocery-lists/:id/receipt-check { files: [{ mime, data (base64) }] }
// Até 8 fotos do cupom (partes de um cupom comprido) OU 1 vídeo curto (até 20 MB, ~30 s; o app confere a duração).
// A IA lê os itens e o total e casa os nomes com a lista; o servidor compara e guarda SÓ o resumo na lista.
// Fotos e vídeo ficam só na memória desta requisição e são descartados. Conta 1 mensagem de IA do plano.
// Montado em app.ts antes do express.json() (precisa de um limite maior).

const LIMITE_CUPOM = 20 * 1024 * 1024;
const MAX_FOTOS_CUPOM = 8;
const TIPOS_VIDEO = ["video/mp4", "video/quicktime", "video/webm", "video/3gpp"];
const lerCupomJson = express.json({ limit: Math.ceil(LIMITE_CUPOM * 1.4) });

const limitadorCupom = rateLimit({
  windowMs: 60 * 1000,
  limit: 4,
  skipFailedRequests: true, // só conta conferências que deram certo (erros de validação não gastam a vez)
  standardHeaders: "draft-8",
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.id ?? "anonimo",
  message: { error: "Muitas conferências em seguida. Espere um minuto e tente de novo." },
});

const corpoCupom = z.object({
  files: z
    .array(z.object({ mime: z.string().trim().toLowerCase(), data: z.string().min(1) }))
    .min(1, "Envie pelo menos uma foto do cupom.")
    .max(MAX_FOTOS_CUPOM, `Até ${MAX_FOTOS_CUPOM} fotos por conferência.`),
});

export const groceryReceiptRouter = Router({ mergeParams: true });
groceryReceiptRouter.post("/", requireAuth, withHousehold, bloqueiaSomenteLeitura, limitadorCupom, (req, res, next) => {
  if (Number(req.header("content-length") ?? 0) > LIMITE_CUPOM * 1.4) return res.status(413).json({ error: "Arquivo grande demais (até 20 MB)." });
  lerCupomJson(req, res, (err?: unknown) => {
    if (err) return res.status((err as { status?: number }).status === 413 ? 413 : 400).json({ error: "Arquivo grande demais (até 20 MB)." });
    next();
  });
}, async (req, res, next) => {
  let arquivos: ArquivoIA[] = [];
  try {
    const p = corpoCupom.safeParse(req.body);
    req.body = undefined;
    if (!p.success) return res.status(400).json({ error: p.error.issues[0]?.message ?? "Envie as fotos do cupom." });
    const videos = p.data.files.filter((f) => TIPOS_VIDEO.includes(f.mime)).length;
    if (p.data.files.some((f) => !TIPOS_FOTO.includes(f.mime) && !TIPOS_VIDEO.includes(f.mime))) return res.status(400).json({ error: "Envie fotos (JPG, PNG, WEBP ou HEIC) ou um vídeo (MP4, MOV ou WEBM)." });
    if (videos > 1 || (videos === 1 && p.data.files.length > 1)) return res.status(400).json({ error: "Envie só um vídeo, ou só fotos." });
    arquivos = p.data.files.map((f) => ({ mime: f.mime, dados: Buffer.from(f.data, "base64") }));
    if (arquivos.reduce((s, a) => s + a.dados.length, 0) > LIMITE_CUPOM) return res.status(413).json({ error: "Arquivo grande demais (até 20 MB)." });
    if (arquivos.some((a) => !a.dados.length)) return res.status(400).json({ error: "Não foi possível ler o arquivo." });

    const l = await prisma.groceryList.findFirst({ where: { id: String(req.params.id), ...scope(req) }, include: { items: true } });
    if (!l) return res.status(404).json({ error: "Lista não encontrada." });
    const householdId = scope(req).householdId;
    await exigirComprasIA(householdId);
    const comPreco = l.items.filter((i) => i.price);
    if (!comPreco.length) return res.status(400).json({ error: "Nenhum item com preço na lista para conferir." });

    const ia = provedorIA();
    if (!ia?.lerCupom) return res.status(503).json({ error: "A conferência do cupom não está disponível agora." });
    const uso = await consumirMensagemIA(householdId);
    if (!uso.ok) throw new LimiteDoPlano(`As leituras de IA deste mês acabaram no plano ${uso.plano.nome} (${uso.plano.mensagensIA} por mês). Veja outro plano em Meu plano.`);

    let resultado: ResultadoConferencia;
    try {
      const cupom = await ia.lerCupom(arquivos, comPreco.map((i) => ({ id: i.id, nome: i.name })));
      if (!cupom.itens.length) return res.status(422).json({ error: "Não consegui ler os itens do cupom. Tente fotos mais nítidas, de perto e com boa luz." });
      resultado = compararCupom(
        comPreco.map((i) => ({ id: i.id, name: i.name, quantity: i.quantity, total: precoDoItem(i).total })),
        cupom,
      );
    } catch (e) {
      console.error("Compras de mercado: falha ao ler o cupom", e instanceof Error ? e.message : e);
      return res.status(502).json({ error: "Não consegui ler o cupom. Tente de novo com fotos mais nítidas." });
    }
    await prisma.groceryList.update({ where: { id: l.id }, data: { receiptCheck: resultado as unknown as Prisma.InputJsonValue, receiptCheckedAt: new Date() } });
    await devolver(req, res);
  } catch (e) {
    next(e);
  } finally {
    for (const a of arquivos) a.dados.fill(0); // descarta o conteúdo (nada é gravado)
    arquivos = [];
  }
});

// DELETE /api/grocery-lists/:id/receipt-check → apaga o resumo da conferência
groceryListsRouter.delete("/:id/receipt-check", async (req, res) => {
  if (!(await listaEditavel(req, res))) return;
  await prisma.groceryList.update({ where: { id: String(req.params.id) }, data: { receiptCheck: Prisma.DbNull, receiptCheckedAt: null } });
  await devolver(req, res);
});

// POST /api/grocery-lists/:id/receipt-check/items { indexes: number[], action: "add" | "contest" | "uncontest" }
// Linhas "cobrado, mas não está na lista": "add" vira item da lista (no carrinho) e sai das diferenças;
// "contest" marca "Não comprei" (fica para contestar no balcão); "uncontest" desfaz.
const acaoCupom = z.object({
  indexes: z.array(z.number().int().min(0)).min(1, "Escolha um item.").max(100),
  action: z.enum(["add", "contest", "uncontest"]),
});
groceryListsRouter.post("/:id/receipt-check/items", validateBody(acaoCupom), async (req, res) => {
  const l = await listaAtiva(req, res);
  if (!l) return;
  const c = l.receiptCheck as unknown as ResultadoConferencia | null;
  if (!c) return res.status(400).json({ error: "Confira o cupom primeiro." });
  const d = req.body as z.infer<typeof acaoCupom>;
  const escolhidas = [...new Set(d.indexes)];
  if (escolhidas.some((i) => c.differences[i]?.kind !== "fora_da_lista")) return res.status(400).json({ error: "Esse item não está mais entre as diferenças. Atualize a tela." });
  if (d.action === "add") {
    const total = await prisma.groceryItem.count({ where: { listId: l.id } });
    if (total + escolhidas.length > MAX_ITENS) return res.status(400).json({ error: `Até ${MAX_ITENS} itens por lista.` });
    const novos = escolhidas.map((i) => ({ ...itemDoCupom(c.differences[i]), listId: l.id, checked: true, createdById: req.user!.id }));
    const resto = { ...c, differences: c.differences.filter((_, i) => !escolhidas.includes(i)) };
    await prisma.$transaction([
      prisma.groceryItem.createMany({ data: novos }),
      prisma.groceryList.update({ where: { id: l.id }, data: { receiptCheck: resto as unknown as Prisma.InputJsonValue } }),
    ]);
  } else {
    const marcar = d.action === "contest";
    const novo = { ...c, differences: c.differences.map((x, i) => (escolhidas.includes(i) ? { ...x, contested: marcar } : x)) };
    await prisma.groceryList.update({ where: { id: l.id }, data: { receiptCheck: novo as unknown as Prisma.InputJsonValue } });
  }
  await tocarEDevolver(req, res);
});

// POST /api/grocery-lists/:id/receipt-check/adjust { apply } → apply=true: ajusta a lista para bater com o
// valor pago (a parte da diferença sem item vira um ajuste no total); apply=false: desfaz o ajuste.
groceryListsRouter.post("/:id/receipt-check/adjust", validateBody(z.object({ apply: z.boolean() })), async (req, res) => {
  const l = await listaAtiva(req, res);
  if (!l) return;
  const c = l.receiptCheck as unknown as ResultadoConferencia | null;
  if (!c) return res.status(400).json({ error: "Confira o cupom primeiro." });
  const itens = await prisma.groceryItem.findMany({ where: { listId: l.id, price: { not: null } } });
  const ajuste = (req.body as { apply: boolean }).apply ? ajusteParaBater(c, totalDaLista(itens)) : ZERO;
  if (ajuste.abs().gt(1000)) return res.status(400).json({ error: "A diferença é grande demais para um ajuste. Confira os itens." });
  const novo = { ...c, adjustment: ajuste.abs().lt("0.01") ? undefined : ajuste.toFixed(2) };
  await prisma.groceryList.update({ where: { id: l.id }, data: { receiptCheck: novo as unknown as Prisma.InputJsonValue } });
  await tocarEDevolver(req, res);
});

// ── Uma lista ─────────────────────────────────

// GET /api/grocery-lists/:id → a lista com os itens (o app chama a cada ~5 s com a tela aberta)
groceryListsRouter.get("/:id", async (req, res) => {
  const l = await buscar(req);
  if (!l) return res.status(404).json({ error: "Lista não encontrada." });
  res.json(serializar(l, await acessoDe(req, l)));
});

// PATCH /api/grocery-lists/:id { name?, budget? } (budget null = sem meta)
groceryListsRouter.patch("/:id", validateBody(z.object({ name: nomeLista.optional(), budget: meta.optional() })), async (req, res) => {
  if (!(await listaAtiva(req, res))) return;
  const d = req.body as { name?: string; budget?: Prisma.Decimal | null };
  await prisma.groceryList.update({
    where: { id: String(req.params.id) },
    data: { ...(d.name !== undefined ? { name: d.name } : {}), ...(d.budget !== undefined ? { budget: d.budget } : {}) },
  });
  await devolver(req, res);
});

// DELETE /api/grocery-lists/:id → apaga a lista (a despesa criada ao finalizar continua)
groceryListsRouter.delete("/:id", async (req, res) => {
  if (!(await listaEditavel(req, res))) return;
  const r = await prisma.groceryList.deleteMany({ where: { id: String(req.params.id), ...scope(req) } });
  if (!r.count) return res.status(404).json({ error: "Lista não encontrada." });
  res.status(204).end();
});

// ── Itens ─────────────────────────────────────

const unidade = z.string().trim().max(20).nullable().optional();
// Atacado: preço de cada unidade + quantidade mínima (2 ou mais). Os dois juntos, ou os dois null (sem atacado).
const atacado = {
  wholesalePrice: valorPositivo.nullable().optional(),
  wholesaleMinQty: quantidade.refine((q) => q.gte(2), "O atacado começa em 2 unidades ou mais.").nullable().optional(),
};
type ComAtacado = { wholesalePrice?: Prisma.Decimal | null; wholesaleMinQty?: Prisma.Decimal | null };
const atacadoCompleto = (d: ComAtacado) =>
  (d.wholesalePrice === undefined && d.wholesaleMinQty === undefined) ||
  (d.wholesalePrice === null && d.wholesaleMinQty === null) ||
  (!!d.wholesalePrice && !!d.wholesaleMinQty);
const msgAtacado = { message: "Informe o preço de atacado e a quantidade mínima juntos.", path: ["wholesalePrice"] };

// Sem preço = item planejado ("a comprar")
const novoItem = z
  .object({
    name: z.string().trim().min(1, "Dê um nome para o item.").max(80),
    price: valorPositivo.nullable().optional(),
    quantity: quantidade.default(new Prisma.Decimal(1)),
    unit: unidade,
    ...atacado,
  })
  .refine(atacadoCompleto, msgAtacado);
const edicaoItem = z
  .object({
    name: z.string().trim().min(1, "Dê um nome para o item.").max(80).optional(),
    price: valorPositivo.nullable().optional(),
    quantity: quantidade.optional(),
    unit: unidade,
    checked: z.boolean().optional(),
    ...atacado,
  })
  .refine(atacadoCompleto, msgAtacado);

const MAX_ITENS = 300;

// POST /api/grocery-lists/:id/items { name, price?, quantity?, unit?, wholesalePrice?, wholesaleMinQty? } → devolve a lista inteira
groceryListsRouter.post("/:id/items", validateBody(novoItem), async (req, res) => {
  const l = await listaAtiva(req, res);
  if (!l) return;
  if ((await prisma.groceryItem.count({ where: { listId: l.id } })) >= MAX_ITENS) return res.status(400).json({ error: `Até ${MAX_ITENS} itens por lista.` });
  const d = req.body as z.infer<typeof novoItem>;
  await prisma.groceryItem.create({
    data: {
      listId: l.id,
      name: d.name,
      price: d.price ?? null,
      quantity: d.quantity,
      unit: d.unit || null,
      wholesalePrice: d.wholesalePrice ?? null,
      wholesaleMinQty: d.wholesaleMinQty ?? null,
      createdById: req.user!.id,
    },
  });
  await tocarEDevolver(req, res, 201);
});

// PATCH /api/grocery-lists/:id/items/:itemId → muda nome, preço (sempre o último; null = volta a "a comprar"),
// quantidade, unidade, atacado ou marcado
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
      ...(d.wholesalePrice !== undefined ? { wholesalePrice: d.wholesalePrice, wholesaleMinQty: d.wholesaleMinQty } : {}),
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
  const total = totalComAjuste(l, itens);
  const comPreco = itens.filter((i) => i.price).length;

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
      notes: `Compras de mercado: ${comPreco} ${comPreco === 1 ? "item" : "itens"}.`,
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
  await devolver(req, res);
});
