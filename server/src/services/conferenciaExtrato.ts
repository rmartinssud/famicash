import type { LinhaExtrato } from "./whatsapp/ia.js";
import { parecidos } from "./comprasMercado.js";

// ─────────────────────────────────────────────
// Conferir extrato (conciliação): compara o que a IA leu no extrato da conta / fatura do cartão
// com os lançamentos do app e devolve SUGESTÕES. Nada muda sem a pessoa aplicar cada uma.
//
// Casamento: mesmo valor (centavos) e mesmo sentido (entrou/saiu) + data ±3 dias (na fatura do
// cartão a data não importa: o conjunto já é o da fatura) + descrição parecida para desempatar.
// Depois: descrição parecida com valor diferente → "valor"; mesmo valor com data 4 a 15 dias
// distante → "data". Sobrou no extrato → "falta" (criar); sobrou no app → "sobra" (pendente/excluir).
// Transferências entre contas próprias e pagamento de fatura nunca viram receita/despesa.
//
// effect: quanto a sugestão, se aplicada, muda o saldo da conta no fim do período (ou o total da
// fatura, com sinal: compra = negativo). Usado para calcular a diferença que ainda sobra
// depois das sugestões (e sugerir o "Ajuste de saldo" só dela).
// ─────────────────────────────────────────────

export type LancamentoConferido = {
  id: string;
  data: string; // "AAAA-MM-DD" (dia em Brasília)
  descricao: string;
  valor: string; // positivo
  entrada: boolean;
  status: "PENDING" | "CONFIRMED";
  transferencia: boolean;
  bloqueado: boolean; // pagamento de fatura: não dá para editar por aqui
  parcelado: boolean; // parcela de compra parcelada no cartão
  noPeriodo: boolean; // só os do período viram "sobra"
};

export type TipoSugestao = "falta" | "sobra" | "valor" | "data" | "efetivar" | "transferencia" | "saldo";
export type AcaoSugestao = "create" | "pending" | "delete" | "fix" | "confirm" | "adjust";

export type Sugestao = {
  id: string;
  kind: TipoSugestao;
  status: "aberta" | "aplicada" | "ignorada";
  simple: boolean; // entra no "Aplicar todas"
  actions: AcaoSugestao[]; // a 1ª é a padrão ("ignorar" sempre pode)
  line: { date: string; description: string; amount: string; in: boolean } | null;
  tx: { id: string; date: string; description: string; amount: string; in: boolean; status: string; transfer: boolean } | null;
  categoryId: string | null;
  newAmount: string | null;
  newDate: string | null;
  effect: string;
  applied?: AcaoSugestao | null;
};

export type ResultadoExtrato = {
  kind: "ACCOUNT" | "CARD";
  periodStart: string;
  periodEnd: string;
  invoiceMonth: string | null;
  statementBalance: string | null; // conta
  statementTotal: string | null; // cartão
  linesRead: number;
  matched: number;
  transfersRecognized: number;
  suggestions: Sugestao[];
  adjustmentIgnored?: boolean;
};

const DIA = 86_400_000;
const cent = (v: string) => Math.round(Number(v) * 100);
const reais = (c: number) => (c / 100).toFixed(2);
const dias = (a: string, b: string) => Math.round((Date.parse(a) - Date.parse(b)) / DIA);
const comSinal = (valor: string, entrada: boolean) => (entrada ? cent(valor) : -cent(valor));

type Estado = { valor: string; entrada: boolean; data: string; confirmado: boolean };

export function compararExtrato({
  tipo,
  linhas,
  lancamentos,
  fim,
}: {
  tipo: "conta" | "cartao";
  linhas: LinhaExtrato[];
  lancamentos: LancamentoConferido[];
  fim: string;
}) {
  const cartao = tipo === "cartao";
  // Quanto o lançamento conta no saldo do fim do período (conta) / no total da fatura (cartão)
  const conta = (e: Estado) => (cartao ? comSinal(e.valor, e.entrada) : e.confirmado && e.data <= fim ? comSinal(e.valor, e.entrada) : 0);
  const antes = (t: LancamentoConferido): Estado => ({ valor: t.valor, entrada: t.entrada, data: t.data, confirmado: t.status === "CONFIRMED" });

  let transfersRecognized = 0;
  const uteis = linhas.filter((l) => {
    // Fatura: "pagamento recebido" é da fatura anterior (transferência); só conta como reconhecida
    if (cartao && l.transferencia) {
      transfersRecognized++;
      return false;
    }
    return true;
  });

  const livreL = new Set(uteis.map((_, i) => i));
  const livreT = new Set(lancamentos.map((_, i) => i));
  const pares: [number, number][] = [];
  const sugestoes: Omit<Sugestao, "id">[] = [];

  // Junta os pares de maior pontuação primeiro (evita casar errado quando há valores repetidos)
  function casar(cond: (l: LinhaExtrato, t: LancamentoConferido) => boolean, pontos: (l: LinhaExtrato, t: LancamentoConferido) => number) {
    const cand: { i: number; j: number; p: number }[] = [];
    for (const i of livreL) for (const j of livreT) if (cond(uteis[i], lancamentos[j])) cand.push({ i, j, p: pontos(uteis[i], lancamentos[j]) });
    cand.sort((a, b) => b.p - a.p);
    const achados: [number, number][] = [];
    for (const c of cand) {
      if (!livreL.has(c.i) || !livreT.has(c.j)) continue;
      livreL.delete(c.i);
      livreT.delete(c.j);
      achados.push([c.i, c.j]);
    }
    return achados;
  }

  const linhaDe = (l: LinhaExtrato) => ({ date: l.data, description: l.descricao, amount: l.valor, in: l.entrada });
  const txDe = (t: LancamentoConferido) => ({ id: t.id, date: t.data, description: t.descricao, amount: t.valor, in: t.entrada, status: t.status, transfer: t.transferencia });
  const base = { status: "aberta" as const, categoryId: null, newAmount: null, newDate: null };
  const pontos = (l: LinhaExtrato, t: LancamentoConferido) => parecidos(l.descricao, t.descricao) * 10 - Math.abs(dias(l.data, t.data)) * (cartao ? 0.01 : 1);

  // 1) Mesmo valor e sentido, data ±3 dias
  for (const [i, j] of casar((l, t) => l.entrada === t.entrada && cent(l.valor) === cent(t.valor) && (cartao || Math.abs(dias(l.data, t.data)) <= 3), pontos)) {
    pares.push([i, j]);
    const l = uteis[i];
    const t = lancamentos[j];
    if (cartao || t.bloqueado) continue;
    const outraData = l.data !== t.data ? l.data : null;
    if (t.status === "PENDING") {
      const depois = { ...antes(t), confirmado: true, data: l.data };
      sugestoes.push({ ...base, kind: "efetivar", simple: true, actions: ["confirm"], line: linhaDe(l), tx: txDe(t), newDate: outraData, effect: reais(conta(depois) - conta(antes(t))) });
    } else if (outraData) {
      const depois = { ...antes(t), data: l.data };
      sugestoes.push({ ...base, kind: "data", simple: true, actions: ["fix"], line: linhaDe(l), tx: txDe(t), newDate: outraData, effect: reais(conta(depois) - conta(antes(t))) });
    }
  }

  // 2) Descrição parecida, valor diferente (mesmo sentido, data ±3 dias)
  const parecida = (l: LinhaExtrato, t: LancamentoConferido) => !t.bloqueado && l.entrada === t.entrada && parecidos(l.descricao, t.descricao) >= 0.5;
  for (const [i, j] of casar((l, t) => parecida(l, t) && cent(l.valor) !== cent(t.valor) && (cartao || Math.abs(dias(l.data, t.data)) <= 3), pontos)) {
    pares.push([i, j]);
    const l = uteis[i];
    const t = lancamentos[j];
    const depois = { ...antes(t), valor: l.valor, confirmado: true, data: cartao ? t.data : l.data };
    sugestoes.push({
      ...base,
      kind: "valor",
      simple: true,
      actions: ["fix"],
      line: linhaDe(l),
      tx: txDe(t),
      newAmount: l.valor,
      newDate: !cartao && l.data !== t.data ? l.data : null,
      effect: reais(conta(depois) - conta(antes(t))),
    });
  }

  // 3) Conta: mesmo valor e descrição parecida, mas a data longe (4 a 15 dias)
  if (!cartao) {
    for (const [i, j] of casar((l, t) => parecida(l, t) && cent(l.valor) === cent(t.valor) && Math.abs(dias(l.data, t.data)) <= 15, pontos)) {
      pares.push([i, j]);
      const l = uteis[i];
      const t = lancamentos[j];
      const depois = { ...antes(t), data: l.data, confirmado: true };
      sugestoes.push({ ...base, kind: "data", simple: true, actions: ["fix"], line: linhaDe(l), tx: txDe(t), newDate: l.data, effect: reais(conta(depois) - conta(antes(t))) });
    }
  }

  // 4) No extrato e não no app
  for (const i of livreL) {
    const l = uteis[i];
    const efeito = reais(conta({ valor: l.valor, entrada: l.entrada, data: l.data, confirmado: true }));
    if (l.transferencia) {
      // Transferência/pagamento de fatura: não vira receita nem despesa (a pessoa lança como transferência)
      sugestoes.push({ ...base, kind: "transferencia", simple: false, actions: [], line: linhaDe(l), tx: null, effect: efeito });
    } else {
      sugestoes.push({ ...base, kind: "falta", simple: true, actions: ["create"], line: linhaDe(l), tx: null, categoryId: l.categoriaId, effect: efeito });
    }
  }

  // 5) No app (no período) e não no extrato. Pendente que não aparece é normal (ainda não aconteceu).
  for (const j of livreT) {
    const t = lancamentos[j];
    if (!t.noPeriodo || (!cartao && t.status === "PENDING")) continue;
    const actions: AcaoSugestao[] = cartao ? (t.parcelado ? [] : ["delete"]) : t.bloqueado ? [] : ["pending", "delete"];
    sugestoes.push({ ...base, kind: "sobra", simple: false, actions, line: null, tx: txDe(t), effect: reais(-conta(antes(t))) });
  }

  const data = (s: Omit<Sugestao, "id">) => s.line?.date ?? s.tx?.date ?? "";
  sugestoes.sort((a, b) => data(a).localeCompare(data(b)));
  return {
    suggestions: sugestoes.map((s, i) => ({ ...s, id: `s${i + 1}` })) as Sugestao[],
    matched: pares.length, // linhas do extrato encontradas no app (com ou sem diferença)
    linesRead: linhas.length,
    transfersRecognized,
  };
}

// Diferença que sobra depois das sugestões ainda em aberto (as aplicadas já estão no app; as ignoradas ficam de fora).
// extrato e app com sinal: conta = saldos; cartão = −total da fatura. Em centavos → texto.
export function diferencaRestante(extrato: string, app: string, sugestoes: Sugestao[]) {
  const abertas = sugestoes.filter((s) => s.status === "aberta" && s.kind !== "saldo").reduce((t, s) => t + cent(s.effect), 0);
  return reais(cent(extrato) - cent(app) - abertas);
}
