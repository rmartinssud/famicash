import { describe, it, expect, afterEach } from "vitest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { mesAtual } from "../src/lib/money.js";
import { definirProvedorIA, normalizarExtrato, type ArquivoIA, type ContextoExtrato, type DadosExtrato, type LinhaExtrato, type ProvedorIA } from "../src/services/whatsapp/ia.js";
import { compararExtrato, diferencaRestante, type LancamentoConferido } from "../src/services/conferenciaExtrato.js";
import { familiaLogada, usuarioLogado } from "./helpers.js";

// ─────────────────────────────────────────────
// Conferir extrato: comparação pura, rota com IA falsa, plano/permissões,
// aplicar sugestões (conta e fatura do cartão) e o arquivo nunca guardado.
// ─────────────────────────────────────────────

const app = createApp();
const DIA = 86_400_000;
const PDF = Buffer.from("%PDF-1.4 extrato falso %%EOF");

afterEach(() => definirProvedorIA(undefined));

const L = (data: string, descricao: string, valor: string, entrada = false, extra: Partial<LinhaExtrato> = {}): LinhaExtrato => ({ data, descricao, valor, entrada, transferencia: false, categoriaId: null, ...extra });
const T = (id: string, data: string, descricao: string, valor: string, entrada = false, extra: Partial<LancamentoConferido> = {}): LancamentoConferido => ({
  id,
  data,
  descricao,
  valor,
  entrada,
  status: "CONFIRMED",
  transferencia: false,
  bloqueado: false,
  parcelado: false,
  noPeriodo: true,
  ...extra,
});

function falso(lerExtrato: (a: ArquivoIA[], c: ContextoExtrato) => Promise<DadosExtrato>): ProvedorIA {
  return {
    nome: "falso",
    transcrever: async () => "",
    lerComprovante: async () => ({ valor: null, data: null, estabelecimento: null, categoriaSugerida: null, tipo: null }),
    lerExtrato,
  };
}

async function entrarComo(householdId: string, role: "MEMBER" | "VIEWER") {
  const u = await usuarioLogado(app, "Leitor Teste");
  const user = await prisma.user.findUniqueOrThrow({ where: { email: u.email } });
  await prisma.householdMember.create({ data: { householdId, userId: user.id, role } });
  return { agent: u.agent, h: { "X-Household-Id": householdId } };
}

type Agente = Awaited<ReturnType<typeof familiaLogada>>["agent"];
const enviar = (agent: Agente, corpo: Record<string, unknown>) => agent.post("/api/statement-checks").send({ files: [{ mime: "application/pdf", data: PDF.toString("base64") }], ...corpo });

describe("conferir extrato: comparação pura", () => {
  it("conta: falta, sobra, valor, data, pendente, transferência e saldo", () => {
    const linhas = [
      L("2026-12-05", "PIX MERCADO BOM PRECO", "50.00"),
      L("2026-12-05", "SALARIO EMPRESA", "3000.00", true),
      L("2026-12-10", "NETFLIX.COM", "55.90"),
      L("2026-12-12", "FARMACIA SAO JOAO", "30.00"),
      L("2026-12-15", "UBER TRIP", "25.00", false, { categoriaId: "cat-transporte" }),
      L("2026-12-18", "TRANSF POUPANCA", "500.00", false, { transferencia: true }),
      L("2026-12-19", "TED MESMA TITULARIDADE", "200.00", false, { transferencia: true }),
      L("2026-12-03", "PADARIA PAO QUENTE", "12.00"),
    ];
    const lanc = [
      T("mercado", "2026-12-05", "Mercado Bom Preço", "50.00"),
      T("salario", "2026-12-04", "Salário", "3000.00", true, { status: "PENDING" }),
      T("netflix", "2026-12-10", "Netflix", "49.90"),
      T("farmacia", "2026-12-20", "Farmácia São João", "30.00"),
      T("academia", "2026-12-08", "Academia", "100.00"),
      T("poupanca", "2026-12-18", "Transferência", "500.00", false, { transferencia: true }),
      T("padaria", "2026-12-02", "Padaria Pão Quente", "12.00"),
      T("conta-luz", "2026-12-19", "Conta de luz", "180.00", false, { status: "PENDING" }), // pendente fora do extrato: normal
      T("fora", "2026-12-28", "Depois do período", "70.00", false, { noPeriodo: false }),
    ];
    const r = compararExtrato({ tipo: "conta", linhas, lancamentos: lanc, fim: "2026-12-20" });
    const por = (k: string) => r.suggestions.filter((s) => s.kind === k);

    expect(r.linesRead).toBe(8);
    expect(r.matched).toBe(6); // mercado, salário, netflix, farmácia, poupança, padaria
    expect(por("efetivar")).toEqual([expect.objectContaining({ tx: expect.objectContaining({ id: "salario" }), newDate: "2026-12-05", effect: "3000.00", actions: ["confirm"], simple: true })]);
    expect(por("valor")).toEqual([expect.objectContaining({ tx: expect.objectContaining({ id: "netflix" }), newAmount: "55.90", effect: "-6.00" })]);
    expect(por("data").map((s) => [s.tx!.id, s.newDate, s.effect])).toEqual([
      ["padaria", "2026-12-03", "0.00"],
      ["farmacia", "2026-12-12", "0.00"],
    ]);
    expect(por("falta")).toEqual([expect.objectContaining({ line: expect.objectContaining({ description: "UBER TRIP" }), categoryId: "cat-transporte", effect: "-25.00", actions: ["create"] })]);
    expect(por("sobra")).toEqual([expect.objectContaining({ tx: expect.objectContaining({ id: "academia" }), actions: ["pending", "delete"], effect: "100.00", simple: false })]);
    // Transferência no extrato que não está no app: reconhecida, nunca sugerida como despesa
    expect(por("transferencia")).toEqual([expect.objectContaining({ line: expect.objectContaining({ description: "TED MESMA TITULARIDADE" }), actions: [] })]);
    expect(r.suggestions.some((s) => s.tx?.id === "poupanca" || s.tx?.id === "conta-luz" || s.tx?.id === "fora")).toBe(false);

    // Saldo: o extrato diz 1000; o app (sem as sugestões) diz 0.
    // Efeitos: +3000 −6 −25 +100 −200 = 2869 → sobram 1000 − 0 − 2869 = −1869 para o ajuste
    expect(diferencaRestante("1000.00", "0.00", r.suggestions)).toBe("-1869.00");
    // Ignorando a sobra (academia fica), o ajuste cobre também ela
    const ignorada = r.suggestions.map((s) => (s.tx?.id === "academia" ? { ...s, status: "ignorada" as const } : s));
    expect(diferencaRestante("1000.00", "0.00", ignorada)).toBe("-1769.00");
  });

  it("cartão: data não importa, pagamento recebido é transferência, parcelada não se exclui por aqui", () => {
    const linhas = [
      L("2026-11-28", "AMAZON MARKETPLACE", "120.00"),
      L("2026-12-02", "PAGAMENTO RECEBIDO", "900.00", true, { transferencia: true }),
      L("2026-12-05", "MAGALU PARC 02/10", "150.00"),
      L("2026-12-06", "ESTORNO AMAZON", "20.00", true),
      L("2026-12-08", "IFOOD", "45.00"),
    ];
    const lanc = [
      T("amazon", "2026-12-20", "Amazon", "120.00"),
      T("magalu", "2027-01-05", "Magalu geladeira", "150.00", false, { parcelado: true }),
      T("ifood", "2026-12-08", "iFood", "40.00"),
      T("tv", "2026-12-01", "TV parcelada", "300.00", false, { parcelado: true }),
      T("cinema", "2026-12-03", "Cinema", "60.00"),
    ];
    const r = compararExtrato({ tipo: "cartao", linhas, lancamentos: lanc, fim: "2026-12-25" });
    const por = (k: string) => r.suggestions.filter((s) => s.kind === k);
    expect(r.transfersRecognized).toBe(1);
    expect(r.matched).toBe(3);
    expect(por("data")).toHaveLength(0);
    expect(por("valor")).toEqual([expect.objectContaining({ tx: expect.objectContaining({ id: "ifood" }), newAmount: "45.00", effect: "-5.00" })]);
    expect(por("falta")).toEqual([expect.objectContaining({ line: expect.objectContaining({ description: "ESTORNO AMAZON", in: true }), effect: "20.00" })]);
    expect(por("sobra").map((s) => [s.tx!.id, s.actions])).toEqual([
      ["tv", []],
      ["cinema", ["delete"]],
    ]);
  });

  it("normaliza o que a IA devolve (valores com vírgula, saldo negativo, categoria inválida)", () => {
    const d = normalizarExtrato(
      {
        linhas: [
          { data: "2026-12-05", descricao: " Mercado ", valor: "1.234,56", entrada: false, transferencia: false, categoriaId: "c1" },
          { data: "05/12/2026", descricao: "sem data", valor: "10", entrada: false },
          { data: "2026-12-06", descricao: "zero", valor: "0" },
          { data: "2026-12-07", descricao: "Outra", valor: "-15.00", entrada: true, categoriaId: "inexistente" },
        ],
        inicio: "2026-12-01",
        fim: "2026-12-31",
        saldoFinal: "-1.050,30",
        totalFatura: null,
      },
      new Set(["c1"]),
    );
    expect(d.linhas).toEqual([
      { data: "2026-12-05", descricao: "Mercado", valor: "1234.56", entrada: false, transferencia: false, categoriaId: "c1" },
      { data: "2026-12-07", descricao: "Outra", valor: "15.00", entrada: true, transferencia: false, categoriaId: null },
    ]);
    expect(d.saldoFinal).toBe("-1050.30");
  });
});

describe("conferir extrato: rota", () => {
  it("conta: lê com a IA, guarda só o resumo e aplica as sugestões com as regras do app", async () => {
    const f = await familiaLogada(app);
    const banco = (await f.agent.post("/api/accounts").send({ name: "Banco Teste", type: "BANK", initialBalance: "1000" })).body.id as string;
    const novo = (d: Record<string, unknown>) => f.agent.post("/api/transactions").send({ accountId: banco, ...d }).then((r) => r.body.id as string);
    const mercado = await novo({ type: "EXPENSE", amount: "50", description: "Mercado Bom Preço", date: "2026-12-05", categoryId: f.categoria("Mercado") });
    const salario = await novo({ type: "INCOME", amount: "3000", description: "Salário", date: "2026-12-04", status: "PENDING", categoryId: f.categoria("Salário") });
    const netflix = await novo({ type: "EXPENSE", amount: "49.90", description: "Netflix", date: "2026-12-10" });
    const academia = await novo({ type: "EXPENSE", amount: "100", description: "Academia", date: "2026-12-08" });
    void mercado;

    let recebido: { arquivos: ArquivoIA[]; ctx: ContextoExtrato } | null = null;
    definirProvedorIA(
      falso(async (arquivos, ctx) => {
        recebido = { arquivos, ctx };
        return {
          linhas: [
            L("2026-12-05", "PIX MERCADO BOM PRECO", "50.00"),
            L("2026-12-05", "SALARIO EMPRESA", "3000.00", true),
            L("2026-12-10", "NETFLIX.COM", "55.90"),
            L("2026-12-15", "UBER TRIP", "25.00", false, { categoriaId: f.categoria("Transporte") }),
            L("2026-12-16", "PIX RECEBIDO", "80.00", true, { categoriaId: f.categoria("Transporte") }), // categoria de despesa numa entrada: descartada
          ],
          inicio: "2026-12-01",
          fim: "2026-12-20",
          saldoFinal: "3900.00",
          totalFatura: null,
        };
      }),
    );

    const r = await enviar(f.agent, { accountId: banco });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(recebido!.ctx).toMatchObject({ tipo: "conta" });
    expect(recebido!.ctx.contas).toContain("Banco Teste");
    // O arquivo foi zerado depois da leitura (nada fica guardado)
    expect(recebido!.arquivos[0].dados.every((b) => b === 0)).toBe(true);

    const c = r.body;
    expect(c).toMatchObject({ kind: "ACCOUNT", periodStart: "2026-12-01", periodEnd: "2026-12-20", linesRead: 5, matched: 3, access: { ai: true, canApply: true } });
    // App no fim do período: 1000 − 50 − 49,90 − 100 = 800,10 (salário pendente não conta)
    expect(c.totals).toMatchObject({ statement: "3900.00", app: "800.10", difference: "3099.90" });
    const s = (k: string) => c.suggestions.find((x: { kind: string }) => x.kind === k);
    const uber = c.suggestions.find((x: { line: { description: string } | null }) => x.line?.description === "UBER TRIP");
    const pix = c.suggestions.find((x: { line: { description: string } | null }) => x.line?.description === "PIX RECEBIDO");
    expect(uber).toMatchObject({ kind: "falta", categoryId: f.categoria("Transporte") });
    expect(pix).toMatchObject({ kind: "falta", categoryId: null });
    expect(s("efetivar").tx.id).toBe(salario);
    expect(s("valor")).toMatchObject({ newAmount: "55.90" });
    expect(s("sobra").tx.id).toBe(academia);
    // Efeitos: +3000 −6 −25 +80 +100 = 3149 → 3099,90 − 3149 = −49,10 para o ajuste
    expect(c.totals.remaining).toBe("-49.10");
    expect(s("saldo")).toMatchObject({ newAmount: "-49.10", actions: ["adjust"] });

    // 1 mensagem de IA; nada do arquivo no banco
    const uso = await prisma.aiUsage.findUnique({ where: { householdId_month: { householdId: f.householdId, month: mesAtual() } } });
    expect(uso?.count).toBe(1);
    const salvo = await prisma.statementCheck.findUniqueOrThrow({ where: { id: c.id } });
    expect(JSON.stringify(salvo)).not.toContain(PDF.toString("base64"));

    // Nada mudou ainda
    expect((await prisma.transaction.findUniqueOrThrow({ where: { id: salario } })).status).toBe("PENDING");

    // Aplicar as simples (com outra categoria no Uber) + marcar a academia como pendente
    const simples = c.suggestions.filter((x: { simple: boolean }) => x.simple).map((x: { id: string; actions: string[] }) => ({ id: x.id, action: x.actions[0] }));
    const ap = await f.agent.post(`/api/statement-checks/${c.id}/apply`).send({
      items: [...simples.map((x: { id: string }) => (x.id === uber.id ? { ...x, categoryId: f.categoria("Lazer") } : x)), { id: s("sobra").id, action: "pending" }],
    });
    expect(ap.status, JSON.stringify(ap.body)).toBe(200);
    expect(ap.body.errors).toEqual([]);
    expect((await prisma.transaction.findUniqueOrThrow({ where: { id: salario } })).status).toBe("CONFIRMED");
    expect((await prisma.transaction.findUniqueOrThrow({ where: { id: netflix } })).amount.toFixed(2)).toBe("55.90");
    expect((await prisma.transaction.findUniqueOrThrow({ where: { id: academia } })).status).toBe("PENDING");
    const criado = await prisma.transaction.findFirstOrThrow({ where: { accountId: banco, description: "UBER TRIP" } });
    expect(criado).toMatchObject({ type: "EXPENSE", status: "CONFIRMED", categoryId: f.categoria("Lazer"), invoiceMonth: null });
    expect(criado.amount.toFixed(2)).toBe("25.00");
    const entrada = await prisma.transaction.findFirstOrThrow({ where: { accountId: banco, description: "PIX RECEBIDO" } });
    expect(entrada.type).toBe("INCOME");

    // A diferença que sobrava continua a mesma; agora o ajuste de saldo (não conta no mês)
    const depois = ap.body.check;
    expect(depois.totals.remaining).toBe("-49.10");
    expect(depois.openCount).toBe(1);
    const aj = await f.agent.post(`/api/statement-checks/${c.id}/apply`).send({ items: [{ id: "saldo", action: "adjust" }] });
    expect(aj.status).toBe(200);
    expect(aj.body.check.totals.remaining).toBe("0.00");
    expect(aj.body.check.suggestions.some((x: { kind: string }) => x.kind === "saldo")).toBe(false);
    const ajuste = await prisma.transaction.findFirstOrThrow({ where: { accountId: banco, isAdjustment: true } });
    expect(ajuste).toMatchObject({ type: "EXPENSE", description: "Ajuste de saldo" });
    expect(ajuste.amount.toFixed(2)).toBe("49.10");
    expect(ajuste.date.toISOString().slice(0, 10)).toBe("2026-12-20");

    // Aplicar de novo a mesma sugestão: recusado, sem duplicar
    const dup = await f.agent.post(`/api/statement-checks/${c.id}/apply`).send({ items: [{ id: uber.id, action: "create" }] });
    expect(dup.body.errors[0].error).toContain("já resolvida");
    expect(await prisma.transaction.count({ where: { accountId: banco, description: "UBER TRIP" } })).toBe(1);

    // Volta depois: a lista e o detalhe; e dá para apagar o resumo
    const lista = await f.agent.get(`/api/statement-checks?accountId=${banco}`);
    expect(lista.body.checks).toHaveLength(1);
    expect((await f.agent.get(`/api/statement-checks/${c.id}`)).body.id).toBe(c.id);
    expect((await f.agent.delete(`/api/statement-checks/${c.id}`)).status).toBe(204);
    expect(await prisma.statementCheck.count({ where: { id: c.id } })).toBe(0);
  });

  it("cartão: compara pela fatura (invoiceMonth) e aplica na fatura certa", async () => {
    const f = await familiaLogada(app);
    const novoCartao = await f.agent.post("/api/cards").send({ name: "Cartão Teste", brand: "VISA", creditLimit: "5000", closingDay: 25, dueDay: 5, color: "#820ad1" });
    expect(novoCartao.status, JSON.stringify(novoCartao.body)).toBe(201);
    const cartao = novoCartao.body.id as string;
    const compra = (d: Record<string, unknown>) => f.agent.post("/api/card-expenses").send({ cardId: cartao, ...d });
    const amazon = await compra({ amount: "120", description: "Amazon", date: "2026-12-10" }); // fatura 2027-01
    expect(amazon.status, JSON.stringify(amazon.body)).toBe(201);
    const ifood = (await compra({ amount: "40", description: "iFood", date: "2026-12-08" })).body.installments[0].id as string;
    const cinema = (await compra({ amount: "60", description: "Cinema", date: "2026-12-03" })).body.installments[0].id as string;
    expect((await prisma.transaction.findUniqueOrThrow({ where: { id: ifood } })).invoiceMonth).toBe("2027-01");

    let ctx: ContextoExtrato | null = null;
    definirProvedorIA(
      falso(async (_a, c) => {
        ctx = c;
        return {
          linhas: [
            L("2026-12-10", "AMAZON BR", "120.00"),
            L("2026-12-02", "PAGAMENTO RECEBIDO", "900.00", true, { transferencia: true }),
            L("2026-12-08", "IFOOD *RESTAURANTE", "45.00"),
            L("2026-12-12", "POSTO SHELL", "200.00", false, { categoriaId: f.categoria("Transporte") }),
            L("2026-12-14", "ESTORNO AMAZON", "20.00", true),
          ],
          inicio: null,
          fim: null,
          saldoFinal: null,
          totalFatura: "345.00",
        };
      }),
    );
    // Sem a fatura escolhida: 400 (sem gastar IA)
    expect((await enviar(f.agent, { accountId: cartao })).status).toBe(400);
    const r = await enviar(f.agent, { accountId: cartao, invoiceMonth: "2027-01" });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(ctx!).toMatchObject({ tipo: "cartao", mesFatura: "2027-01" });
    const c = r.body;
    expect(c).toMatchObject({ kind: "CARD", invoiceMonth: "2027-01", transfersRecognized: 1, totals: { statement: "345.00", app: "220.00", difference: "125.00" } });
    // Efeitos (compra = −): ifood −5, posto −200, estorno +20, cinema +60 → resta 0
    expect(c.totals.remaining).toBe("0.00");
    expect(c.suggestions.some((x: { kind: string }) => x.kind === "saldo")).toBe(false);

    const achar = (fn: (x: any) => boolean) => c.suggestions.find(fn);
    const posto = achar((x) => x.line?.description === "POSTO SHELL");
    const estorno = achar((x) => x.line?.description === "ESTORNO AMAZON");
    const valor = achar((x) => x.kind === "valor");
    const sobra = achar((x) => x.kind === "sobra");
    expect(sobra.tx.id).toBe(cinema);
    const ap = await f.agent.post(`/api/statement-checks/${c.id}/apply`).send({
      items: [
        { id: posto.id, action: "create" },
        { id: estorno.id, action: "create" },
        { id: valor.id, action: "fix" },
        { id: sobra.id, action: "delete" },
      ],
    });
    expect(ap.status, JSON.stringify(ap.body)).toBe(200);
    expect(ap.body.errors).toEqual([]);
    const p = await prisma.transaction.findFirstOrThrow({ where: { accountId: cartao, description: "POSTO SHELL" } });
    expect(p).toMatchObject({ type: "EXPENSE", invoiceMonth: "2027-01", status: "CONFIRMED", categoryId: f.categoria("Transporte") });
    expect(p.purchaseId).toBeTruthy();
    const e = await prisma.transaction.findFirstOrThrow({ where: { accountId: cartao, description: "ESTORNO AMAZON" } });
    expect(e.amount.toFixed(2)).toBe("-20.00");
    expect(e.invoiceMonth).toBe("2027-01");
    expect((await prisma.transaction.findUniqueOrThrow({ where: { id: ifood } })).amount.toFixed(2)).toBe("45.00");
    expect(await prisma.transaction.count({ where: { id: cinema } })).toBe(0);
    expect(ap.body.check.totals).toMatchObject({ app: "345.00", difference: "0.00", remaining: "0.00" });
    // O pagamento recebido nunca vira lançamento
    expect(await prisma.transaction.count({ where: { householdId: f.householdId, description: "PAGAMENTO RECEBIDO" } })).toBe(0);
  });

  it("Grátis: 403 sem gastar IA; arquivo inválido: 400", async () => {
    const f = await familiaLogada(app);
    let chamou = false;
    definirProvedorIA(
      falso(async () => {
        chamou = true;
        return { linhas: [], inicio: null, fim: null, saldoFinal: null, totalFatura: null };
      }),
    );
    expect((await enviar(f.agent, { accountId: f.carteiraId, files: [{ mime: "text/plain", data: "eA==" }] })).status).toBe(400);
    const doisPdf = { mime: "application/pdf", data: PDF.toString("base64") };
    expect((await enviar(f.agent, { accountId: f.carteiraId, files: [doisPdf, { mime: "image/jpeg", data: "/9j/" }] })).status).toBe(400);

    await prisma.household.update({ where: { id: f.householdId }, data: { trialEndsAt: new Date(Date.now() - DIA), plan: "GRATIS", planEndsAt: null } });
    const r = await enviar(f.agent, { accountId: f.carteiraId });
    expect(r.status).toBe(403);
    expect(r.body).toMatchObject({ upgrade: true });
    expect(r.body.error).toContain("planos pagos");
    expect(chamou).toBe(false);
    expect(await prisma.aiUsage.count({ where: { householdId: f.householdId, month: mesAtual() } })).toBe(0);
    expect((await f.agent.get("/api/statement-checks")).body.access).toEqual({ ai: false, canApply: true });
  });

  it("VIEWER: vê as conferências, mas não envia nem aplica", async () => {
    const f = await familiaLogada(app);
    definirProvedorIA(falso(async () => ({ linhas: [L("2026-12-05", "UBER", "25.00")], inicio: "2026-12-01", fim: "2026-12-10", saldoFinal: "975.00", totalFatura: null })));
    const c = (await enviar(f.agent, { accountId: f.carteiraId })).body;
    const v = await entrarComo(f.householdId, "VIEWER");
    const r = await v.agent.post("/api/statement-checks").set(v.h).send({ accountId: f.carteiraId, files: [{ mime: "application/pdf", data: PDF.toString("base64") }] });
    expect(r.status).toBe(403);
    const ap = await v.agent.post(`/api/statement-checks/${c.id}/apply`).set(v.h).send({ items: [{ id: c.suggestions[0].id, action: "create" }] });
    expect(ap.status).toBe(403);
    expect(await prisma.transaction.count({ where: { householdId: f.householdId, description: "UBER" } })).toBe(0);
    const visto = await v.agent.get(`/api/statement-checks/${c.id}`).set(v.h);
    expect(visto.status).toBe(200);
    expect(visto.body.access).toEqual({ ai: false, canApply: false });
    expect((await v.agent.delete(`/api/statement-checks/${c.id}`).set(v.h)).status).toBe(403);
    expect(await prisma.aiUsage.count({ where: { householdId: f.householdId, month: mesAtual() } })).toBe(1);
  });
});
