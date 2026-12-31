import express, { Router, type Request } from "express";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import rateLimit from "express-rate-limit";
import { Prisma, type FinancialAccount, type StatementCheck } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { requireAuth } from "../middleware/requireAuth.js";
import { withHousehold, scope, bloqueiaSomenteLeitura } from "../middleware/household.js";
import { validateBody, validateQuery } from "../middleware/validate.js";
import { mesSchema, partesLocais, hojeComoData } from "../lib/money.js";
import { consumirMensagemIA, exigirConferenciaIA, LimiteDoPlano, planoDoEspaco } from "../services/planos.js";
import { provedorIA, type ArquivoIA } from "../services/whatsapp/ia.js";
import { datasDaFatura } from "../services/cartoes.js";
import { faturasComPagamento } from "../services/lancamentos.js";
import { apagarArquivos } from "../services/armazenamento.js";
import { compararExtrato, diferencaRestante, type AcaoSugestao, type LancamentoConferido, type ResultadoExtrato, type Sugestao } from "../services/conferenciaExtrato.js";

// ─────────────────────────────────────────────
// Conferir extrato (planos pagos): a pessoa escolhe uma conta OU a fatura de um cartão e envia
// o extrato (1 PDF ou até 8 fotos, até 20 MB). A IA lê os lançamentos; o servidor compara com o
// app e guarda SÓ o resumo (sugestões). O arquivo fica só na memória desta requisição e é zerado.
// Nada muda no app até a pessoa aplicar cada sugestão (POST /:id/apply). Conta 1 mensagem de IA.
// ─────────────────────────────────────────────

const DIA = 86_400_000;
const LIMITE = 20 * 1024 * 1024;
const MAX_FOTOS = 8;
const TIPOS_FOTO = ["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"];
const PDF = "application/pdf";

const diaLocal = (d: Date) => {
  const { mes, dia } = partesLocais(d);
  return `${mes}-${String(dia).padStart(2, "0")}`;
};
const comoData = (dia: string) => new Date(`${dia}T12:00:00.000Z`);
// Fim do dia (Brasília) = 00:00 do dia seguinte às 03:00 UTC
const fimDoDia = (dia: string) => new Date(Date.parse(`${dia}T03:00:00.000Z`) + DIA);

const limitador = rateLimit({
  windowMs: 60 * 1000,
  limit: 4,
  skipFailedRequests: true,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.id ?? "anonimo",
  message: { error: "Muitas conferências em seguida. Espere um minuto e tente de novo." },
});
const lerJson = express.json({ limit: Math.ceil(LIMITE * 1.4) });

const corpoEnvio = z.object({
  accountId: z.string().min(1, "Escolha a conta ou o cartão."),
  invoiceMonth: mesSchema.nullable().optional(),
  files: z
    .array(z.object({ mime: z.string().trim().toLowerCase(), data: z.string().min(1) }))
    .min(1, "Envie o extrato (PDF ou fotos).")
    .max(MAX_FOTOS, `Até ${MAX_FOTOS} fotos por conferência.`),
});

// Saldo da conta no fim do dia "fim" (só confirmados), igual a contasComSaldo
async function saldoNoFim(householdId: string, conta: FinancialAccount, fim: string) {
  const ate = { lt: fimDoDia(fim) };
  const base = { householdId, status: "CONFIRMED" as const, date: ate };
  const [somas, saiu, entrou] = await Promise.all([
    prisma.transaction.groupBy({ by: ["type"], where: { ...base, accountId: conta.id, type: { in: ["INCOME", "EXPENSE"] }, invoiceMonth: null }, _sum: { amount: true } }),
    prisma.transaction.aggregate({ where: { ...base, accountId: conta.id, type: "TRANSFER" }, _sum: { amount: true } }),
    prisma.transaction.aggregate({ where: { ...base, toAccountId: conta.id, type: "TRANSFER" }, _sum: { amount: true } }),
  ]);
  let saldo = conta.initialBalance;
  for (const s of somas) if (s._sum.amount) saldo = s.type === "INCOME" ? saldo.plus(s._sum.amount) : saldo.minus(s._sum.amount);
  return saldo.minus(saiu._sum.amount ?? 0).plus(entrou._sum.amount ?? 0);
}

// Total da fatura do cartão no app (compras − estornos)
async function totalDaFatura(householdId: string, cartaoId: string, mes: string) {
  const r = await prisma.transaction.aggregate({ where: { householdId, accountId: cartaoId, type: "EXPENSE", invoiceMonth: mes }, _sum: { amount: true } });
  return r._sum.amount ?? new Prisma.Decimal(0);
}

// Conferência no formato do JSON, com a diferença calculada AGORA (o app pode ter mudado)
async function serializar(c: StatementCheck & { account: FinancialAccount }, req: Request) {
  const r = c.result as unknown as ResultadoExtrato;
  const sugestoes = [...r.suggestions];
  let resumo: Record<string, string | null>;
  if (r.kind === "ACCOUNT") {
    const app = (await saldoNoFim(c.householdId, c.account, r.periodEnd)).toFixed(2);
    const resta = r.statementBalance !== null ? diferencaRestante(r.statementBalance, app, sugestoes) : null;
    resumo = { statement: r.statementBalance, app, difference: r.statementBalance !== null ? (Number(r.statementBalance) - Number(app)).toFixed(2) : null, remaining: resta };
    if (resta !== null && Math.abs(Number(resta)) >= 0.01 && !r.adjustmentIgnored) {
      sugestoes.push({
        id: "saldo",
        kind: "saldo",
        status: "aberta",
        simple: false,
        actions: ["adjust"],
        line: null,
        tx: null,
        categoryId: null,
        newAmount: resta,
        newDate: r.periodEnd,
        effect: resta,
      });
    }
  } else {
    const app = (await totalDaFatura(c.householdId, c.accountId, r.invoiceMonth!)).toFixed(2);
    // Com sinal (compra = negativo) para usar o mesmo cálculo da conta
    const resta = r.statementTotal !== null ? (-Number(diferencaRestante((-Number(r.statementTotal)).toFixed(2), (-Number(app)).toFixed(2), sugestoes))).toFixed(2) : null;
    resumo = { statement: r.statementTotal, app, difference: r.statementTotal !== null ? (Number(r.statementTotal) - Number(app)).toFixed(2) : null, remaining: resta };
  }
  const { plano } = await planoDoEspaco(c.householdId);
  const leitor = req.household?.role === "VIEWER";
  return {
    id: c.id,
    kind: r.kind,
    account: { id: c.account.id, name: c.account.name, type: c.account.type },
    periodStart: r.periodStart,
    periodEnd: r.periodEnd,
    invoiceMonth: r.invoiceMonth,
    linesRead: r.linesRead,
    matched: r.matched,
    transfersRecognized: r.transfersRecognized,
    totals: resumo,
    suggestions: sugestoes,
    openCount: sugestoes.filter((s) => s.status === "aberta" && s.actions.length).length,
    createdAt: c.createdAt.toISOString(),
    access: { ai: plano.comprasIA && !leitor, canApply: !leitor },
  };
}

// ── Envio do extrato (montado em app.ts antes do express.json) ──
// POST /api/statement-checks { accountId, invoiceMonth? (cartão), files: [{ mime, data (base64) }] }
export const statementUploadRouter = Router();
statementUploadRouter.post(
  "/",
  requireAuth,
  withHousehold,
  bloqueiaSomenteLeitura,
  limitador,
  (req, res, next) => {
    if (Number(req.header("content-length") ?? 0) > LIMITE * 1.4) return res.status(413).json({ error: "Arquivo grande demais (até 20 MB)." });
    lerJson(req, res, (err?: unknown) => {
      if (err) return res.status((err as { status?: number }).status === 413 ? 413 : 400).json({ error: "Arquivo grande demais (até 20 MB)." });
      next();
    });
  },
  async (req, res, next) => {
    let arquivos: ArquivoIA[] = [];
    try {
      const p = corpoEnvio.safeParse(req.body);
      req.body = undefined;
      if (!p.success) return res.status(400).json({ error: p.error.issues[0]?.message ?? "Envie o extrato." });
      const { files, accountId, invoiceMonth } = p.data;
      if (files.some((f) => f.mime !== PDF && !TIPOS_FOTO.includes(f.mime))) return res.status(400).json({ error: "Envie um PDF ou fotos (JPG, PNG, WEBP ou HEIC)." });
      if (files.some((f) => f.mime === PDF) && files.length > 1) return res.status(400).json({ error: "Envie só um PDF, ou só fotos." });
      arquivos = files.map((f) => ({ mime: f.mime, dados: Buffer.from(f.data, "base64") }));
      if (arquivos.reduce((s, a) => s + a.dados.length, 0) > LIMITE) return res.status(413).json({ error: "Arquivo grande demais (até 20 MB)." });
      if (arquivos.some((a) => !a.dados.length)) return res.status(400).json({ error: "Não foi possível ler o arquivo." });

      const householdId = scope(req).householdId;
      const conta = await prisma.financialAccount.findFirst({ where: { id: accountId, householdId } });
      if (!conta) return res.status(404).json({ error: "Conta não encontrada." });
      const cartao = conta.type === "CREDIT_CARD";
      if (cartao && !invoiceMonth) return res.status(400).json({ error: "Escolha a fatura (mês) do cartão." });
      if (cartao && (!conta.closingDay || !conta.dueDay)) return res.status(400).json({ error: "Cadastre o dia de fechamento e de vencimento do cartão antes." });

      await exigirConferenciaIA(householdId); // Grátis: 403 antes de gastar IA
      const ia = provedorIA();
      if (!ia?.lerExtrato) return res.status(503).json({ error: "A conferência de extrato não está disponível agora." });
      const uso = await consumirMensagemIA(householdId);
      if (!uso.ok) throw new LimiteDoPlano(`As leituras de IA deste mês acabaram no plano ${uso.plano.nome} (${uso.plano.mensagensIA} por mês). Veja outro plano em Meu plano.`);

      const [categorias, contas] = await Promise.all([
        prisma.category.findMany({ where: { householdId }, select: { id: true, name: true, type: true } }),
        prisma.financialAccount.findMany({ where: { householdId }, select: { name: true } }),
      ]);

      let lido;
      try {
        lido = await ia.lerExtrato(arquivos, {
          tipo: cartao ? "cartao" : "conta",
          hoje: diaLocal(new Date()),
          categorias: categorias.map((c) => ({ id: c.id, nome: c.name, tipo: c.type })),
          contas: contas.map((c) => c.name),
          mesFatura: invoiceMonth ?? null,
        });
      } catch (e) {
        console.error("Conferir extrato: falha ao ler", e instanceof Error ? e.message : e);
        return res.status(502).json({ error: "Não consegui ler o extrato. Tente o PDF do banco ou fotos mais nítidas." });
      }
      if (!lido.linhas.length) return res.status(422).json({ error: "Não encontrei lançamentos no arquivo. Envie o PDF do extrato/fatura ou prints mais nítidos." });

      // Categoria sugerida só vale se combinar com o sentido (entrada = receita; saída = despesa; cartão = despesa)
      const tipoCat = new Map(categorias.map((c) => [c.id, c.type]));
      for (const l of lido.linhas) {
        const esperado = cartao || !l.entrada ? "EXPENSE" : "INCOME";
        if (l.categoriaId && tipoCat.get(l.categoriaId) !== esperado) l.categoriaId = null;
      }

      const datas = lido.linhas.map((l) => l.data).sort();
      let inicio: string;
      let fim: string;
      let lancamentos: LancamentoConferido[];
      if (cartao) {
        const { closingDate } = datasDaFatura(invoiceMonth!, { closingDay: conta.closingDay!, dueDay: conta.dueDay! });
        inicio = datas[0];
        fim = diaLocal(closingDate) > datas[datas.length - 1] ? diaLocal(closingDate) : datas[datas.length - 1];
        const doApp = await prisma.transaction.findMany({ where: { householdId, accountId: conta.id, type: "EXPENSE", invoiceMonth } });
        lancamentos = doApp.map((t) => ({
          id: t.id,
          data: diaLocal(t.date),
          descricao: t.description,
          valor: t.amount.abs().toFixed(2),
          entrada: t.amount.lt(0),
          status: t.status,
          transferencia: false,
          bloqueado: false,
          parcelado: (t.installmentTotal ?? 1) >= 2,
          noPeriodo: true,
        }));
      } else {
        inicio = lido.inicio && lido.inicio <= datas[0] ? lido.inicio : datas[0];
        fim = lido.fim && lido.fim >= datas[datas.length - 1] ? lido.fim : datas[datas.length - 1];
        const doApp = await prisma.transaction.findMany({
          where: {
            householdId,
            isAdjustment: false,
            date: { gte: new Date(Date.parse(`${inicio}T03:00:00.000Z`) - 15 * DIA), lt: new Date(fimDoDia(fim).getTime() + 15 * DIA) },
            OR: [
              { accountId: conta.id, type: { in: ["INCOME", "EXPENSE"] }, invoiceMonth: null },
              { accountId: conta.id, type: "TRANSFER" },
              { toAccountId: conta.id, type: "TRANSFER" },
            ],
          },
        });
        lancamentos = doApp.map((t) => {
          const data = diaLocal(t.date);
          return {
            id: t.id,
            data,
            descricao: t.description,
            valor: t.amount.toFixed(2),
            entrada: t.type === "INCOME" || (t.type === "TRANSFER" && t.toAccountId === conta.id),
            status: t.status,
            transferencia: t.type === "TRANSFER",
            bloqueado: t.type === "TRANSFER" && t.invoiceMonth !== null,
            parcelado: false,
            noPeriodo: data >= inicio && data <= fim,
          };
        });
      }

      const comparado = compararExtrato({ tipo: cartao ? "cartao" : "conta", linhas: lido.linhas, lancamentos, fim });
      const resultado: ResultadoExtrato = {
        kind: cartao ? "CARD" : "ACCOUNT",
        periodStart: inicio,
        periodEnd: fim,
        invoiceMonth: cartao ? invoiceMonth! : null,
        statementBalance: cartao ? null : lido.saldoFinal,
        statementTotal: cartao ? lido.totalFatura : null,
        ...comparado,
      };
      const criado = await prisma.statementCheck.create({
        data: {
          householdId,
          accountId: conta.id,
          createdById: req.user!.id,
          kind: resultado.kind,
          periodStart: comoData(inicio),
          periodEnd: comoData(fim),
          invoiceMonth: resultado.invoiceMonth,
          result: resultado as unknown as Prisma.InputJsonValue,
        },
        include: { account: true },
      });
      res.status(201).json(await serializar(criado, req));
    } catch (e) {
      next(e);
    } finally {
      for (const a of arquivos) a.dados.fill(0); // descarta o conteúdo (nada é gravado)
      arquivos = [];
    }
  },
);

// ── Resumos guardados e aplicar sugestões ──
export const statementChecksRouter = Router();
statementChecksRouter.use(requireAuth, withHousehold, bloqueiaSomenteLeitura);

// GET /api/statement-checks?accountId=&invoiceMonth= → conferências guardadas (mais novas primeiro) + se a IA está liberada
statementChecksRouter.get("/", validateQuery(z.object({ accountId: z.string().min(1).optional(), invoiceMonth: mesSchema.optional() })), async (req, res) => {
  const q = req.query as { accountId?: string; invoiceMonth?: string };
  const lista = await prisma.statementCheck.findMany({
    where: { ...scope(req), ...(q.accountId ? { accountId: q.accountId } : {}), ...(q.invoiceMonth ? { invoiceMonth: q.invoiceMonth } : {}) },
    include: { account: { select: { id: true, name: true, type: true } } },
    orderBy: { createdAt: "desc" },
    take: 20,
  });
  const { plano } = await planoDoEspaco(scope(req).householdId);
  const leitor = req.household?.role === "VIEWER";
  res.json({
    access: { ai: plano.comprasIA && !leitor, canApply: !leitor },
    checks: lista.map((c) => {
      const r = c.result as unknown as ResultadoExtrato;
      return {
        id: c.id,
        kind: r.kind,
        account: c.account,
        periodStart: r.periodStart,
        periodEnd: r.periodEnd,
        invoiceMonth: r.invoiceMonth,
        openCount: r.suggestions.filter((s) => s.status === "aberta" && s.actions.length).length,
        createdAt: c.createdAt.toISOString(),
      };
    }),
  });
});

async function buscar(req: Request) {
  return prisma.statementCheck.findFirst({ where: { id: String(req.params.id), ...scope(req) }, include: { account: true } });
}

statementChecksRouter.get("/:id", async (req, res) => {
  const c = await buscar(req);
  if (!c) return res.status(404).json({ error: "Conferência não encontrada." });
  res.json(await serializar(c, req));
});

statementChecksRouter.delete("/:id", async (req, res) => {
  const c = await buscar(req);
  if (!c) return res.status(404).json({ error: "Conferência não encontrada." });
  await prisma.statementCheck.delete({ where: { id: c.id } });
  res.status(204).end();
});

// POST /api/statement-checks/:id/apply { items: [{ id, action: create|pending|delete|fix|confirm|adjust|ignore, categoryId? }] }
// Aplica uma a uma, com as mesmas regras das telas de lançamento/cartão; devolve a conferência e os erros de cada uma.
const corpoAplicar = z.object({
  items: z
    .array(
      z.object({
        id: z.string().min(1),
        action: z.enum(["create", "pending", "delete", "fix", "confirm", "adjust", "ignore"]),
        categoryId: z.string().min(1).nullable().optional(),
      }),
    )
    .min(1)
    .max(300),
});

class Recusa extends Error {}
const PAGA = "Esta fatura já tem pagamento. Desfaça o pagamento antes.";

statementChecksRouter.post("/:id/apply", validateBody(corpoAplicar), async (req, res) => {
  const c = await buscar(req);
  if (!c) return res.status(404).json({ error: "Conferência não encontrada." });
  const { items } = req.body as z.infer<typeof corpoAplicar>;
  const r = c.result as unknown as ResultadoExtrato;
  const householdId = scope(req).householdId;
  const conta = c.account;
  const cartao = r.kind === "CARD";
  const erros: { id: string; error: string }[] = [];

  async function travada(mes: string | null) {
    if (mes && (await faturasComPagamento(householdId, conta.id, [mes])).length) throw new Recusa(PAGA);
  }
  async function categoriaValida(id: string | null | undefined, tipo: "INCOME" | "EXPENSE") {
    if (!id) return null;
    const cat = await prisma.category.findFirst({ where: { id, householdId } });
    if (!cat) throw new Recusa("Categoria não encontrada.");
    if (cat.type !== tipo) throw new Recusa("A categoria não combina com o tipo do lançamento.");
    return cat.id;
  }
  async function lancamentoDe(s: Sugestao) {
    const t = await prisma.transaction.findFirst({ where: { id: s.tx!.id, householdId, OR: [{ accountId: conta.id }, { toAccountId: conta.id }] } });
    if (!t) throw new Recusa("Esse lançamento não existe mais.");
    if (!cartao && (t.isAdjustment || t.invoiceMonth !== null)) throw new Recusa("Esse lançamento não pode ser alterado por aqui.");
    if (cartao) await travada(t.invoiceMonth);
    return t;
  }

  async function aplicar(s: Sugestao, acao: AcaoSugestao, categoryId: string | null | undefined) {
    if (s.kind === "saldo") {
      // Ajuste de saldo (o mesmo de Contas → Ajustar saldo), na data do fim do extrato. Recalculado agora.
      const atual = await serializar(c!, req);
      const resta = Number(atual.totals.remaining ?? 0);
      if (Math.abs(resta) < 0.01) return;
      await prisma.transaction.create({
        data: { householdId, accountId: conta.id, createdById: req.user!.id, type: resta > 0 ? "INCOME" : "EXPENSE", amount: Math.abs(resta).toFixed(2), description: "Ajuste de saldo", date: comoData(r.periodEnd), status: "CONFIRMED", isAdjustment: true },
      });
      return;
    }
    if (acao === "create") {
      const l = s.line!;
      if (cartao) {
        if (conta.archivedAt) throw new Recusa("Este cartão está arquivado. Reative para lançar compras.");
        await travada(r.invoiceMonth);
        const cat = await categoriaValida(categoryId !== undefined ? categoryId : s.categoryId, "EXPENSE");
        // Crédito/estorno na fatura: despesa com valor negativo (igual ao estorno do cartão)
        await prisma.transaction.create({
          data: {
            householdId,
            createdById: req.user!.id,
            type: "EXPENSE",
            accountId: conta.id,
            categoryId: cat,
            amount: l.in ? `-${l.amount}` : l.amount,
            description: l.description,
            date: comoData(l.date),
            status: "CONFIRMED",
            invoiceMonth: r.invoiceMonth,
            purchaseId: l.in ? null : randomUUID(),
          },
        });
      } else {
        const tipo = l.in ? "INCOME" : "EXPENSE";
        const cat = await categoriaValida(categoryId !== undefined ? categoryId : s.categoryId, tipo);
        await prisma.transaction.create({
          data: { householdId, createdById: req.user!.id, type: tipo, accountId: conta.id, categoryId: cat, amount: l.amount, description: l.description, date: comoData(l.date), status: hojeComoData() >= comoData(l.date) ? "CONFIRMED" : "PENDING" },
        });
      }
      return;
    }
    const t = await lancamentoDe(s);
    if (acao === "confirm") {
      await prisma.transaction.update({ where: { id: t.id }, data: { status: "CONFIRMED", ...(s.newDate ? { date: comoData(s.newDate) } : {}) } });
    } else if (acao === "pending") {
      if (cartao) throw new Recusa("Compra no cartão não fica pendente.");
      await prisma.transaction.update({ where: { id: t.id }, data: { status: "PENDING" } });
    } else if (acao === "fix") {
      if (s.newAmount) {
        if (!cartao && (await prisma.transactionSplit.count({ where: { transactionId: t.id } }))) {
          throw new Recusa("Lançamento com várias categorias: corrija o valor pela tela do lançamento.");
        }
        const novo = t.amount.lt(0) ? `-${s.newAmount}` : s.newAmount;
        await prisma.transaction.update({ where: { id: t.id }, data: { amount: novo, ...(cartao ? {} : { fees: null, discount: null, status: "CONFIRMED" }), ...(s.newDate && !cartao ? { date: comoData(s.newDate) } : {}) } });
      } else if (s.newDate && !cartao) {
        await prisma.transaction.update({ where: { id: t.id }, data: { date: comoData(s.newDate), status: "CONFIRMED" } });
      }
    } else if (acao === "delete") {
      if (cartao && (t.installmentTotal ?? 1) >= 2) throw new Recusa("Compra parcelada: apague pela tela da compra.");
      const anexos = await prisma.transactionAttachment.findMany({ where: { transactionId: t.id }, select: { storageKey: true } });
      await prisma.transaction.delete({ where: { id: t.id } });
      await apagarArquivos(anexos.map((a) => a.storageKey));
    }
  }

  for (const it of items) {
    if (it.id === "saldo") {
      if (r.kind !== "ACCOUNT" || (it.action !== "adjust" && it.action !== "ignore")) {
        erros.push({ id: it.id, error: "Ação inválida." });
        continue;
      }
      if (it.action === "ignore") r.adjustmentIgnored = true;
      else await aplicar({ id: "saldo", kind: "saldo" } as Sugestao, "adjust", null);
      continue;
    }
    const s = r.suggestions.find((x) => x.id === it.id);
    if (!s || s.status !== "aberta") {
      erros.push({ id: it.id, error: "Sugestão não encontrada ou já resolvida." });
      continue;
    }
    if (it.action === "ignore") {
      s.status = "ignorada";
      continue;
    }
    if (!s.actions.includes(it.action as AcaoSugestao)) {
      erros.push({ id: it.id, error: "Ação inválida para esta sugestão." });
      continue;
    }
    try {
      await aplicar(s, it.action as AcaoSugestao, it.categoryId);
      s.status = "aplicada";
      s.applied = it.action as AcaoSugestao;
      if (it.action === "create" && it.categoryId !== undefined) s.categoryId = it.categoryId;
    } catch (e) {
      if (!(e instanceof Recusa)) throw e;
      erros.push({ id: it.id, error: e.message });
    }
  }

  const salvo = await prisma.statementCheck.update({ where: { id: c.id }, data: { result: r as unknown as Prisma.InputJsonValue }, include: { account: true } });
  res.json({ check: await serializar(salvo, req), errors: erros });
});
