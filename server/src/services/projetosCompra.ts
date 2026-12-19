import { Prisma } from "@prisma/client";
import { Decimal, ZERO, somarMeses } from "../lib/money.js";

// ─────────────────────────────────────────────
// Projetos de compra: "melhor mês para comprar" (cálculo determinístico, sem IA).
// Função pura: recebe o histórico e os compromissos já somados e devolve o plano.
// Quem busca os dados no banco é routes/purchaseProjects.ts.
// ─────────────────────────────────────────────

type D = Prisma.Decimal;

// Meses em que o projeto pode COMEÇAR (a partir do mês que vem)
export const HORIZONTE = 12;
// Meses olhados ao todo: um parcelado de até 24x que começa no 12º mês vai até o 35º
export const MESES_OLHADOS = HORIZONTE + 24 - 1;
export const MAX_PARCELAS = 24;
export const TETO_PADRAO = 30;

const NOMES_MES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];

// "2027-03" → "março/2027"
export function nomeDoMes(mes: string) {
  const [ano, m] = mes.split("-").map(Number);
  return `${NOMES_MES[m - 1]}/${ano}`;
}

const reais = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
// Sempre com espaço comum (o Intl usa espaço fino)
export const emReais = (v: D) => reais.format(v.toNumber()).replace(/\s/g, " ");

export type MesHistorico = { mes: string; receitas: D; despesas: D };
export type Compromissos = { parcelas: D; pendentes: D };

export type ProjetoParaPlano = {
  id: string;
  nome: string;
  total: D;
  pagamento: "CASH" | "INSTALLMENTS";
  parcelas: number;
};

export type Reserva = { nome: string; aporteMensal: D; falta: D } | null;

// Mês com planejamento ATIVO (Planejamento do mês/trimestre): a folga desse mês vem do plano.
// base = receitas − fixas − variáveis − objetivos planejados; reserva = aporte planejado na reserva.
export type MesPlanejado = { base: D; reserva: D };

export type EntradaPlano = {
  mesInicial: string; // primeiro mês do plano ("AAAA-MM", o mês que vem)
  historico: MesHistorico[]; // meses completos; despesas JÁ sem as parcelas de compras parceladas
  compromissos: Record<string, Compromissos>; // por mês futuro
  reserva: Reserva;
  tetoPercent: number;
  projetos: ProjetoParaPlano[]; // só os planejados, na ordem de prioridade
  planejados?: Record<string, MesPlanejado>; // meses com planejamento ativo (substituem a folga base)
};

export type MesDoPlano = {
  month: string;
  planned: boolean; // a folga deste mês veio de um planejamento ativo
  baseSlack: string;
  installments: string; // parcelas de cartão já lançadas
  pending: string; // despesas pendentes/agendadas
  reserve: string; // aporte da reserva de emergência
  slack: string; // folga do mês antes dos projetos
  projects: string; // o que os projetos reservaram
  free: string; // o que sobra depois dos projetos
};

export type Sugestao = {
  projectId: string;
  fits: boolean;
  month: string | null;
  monthLabel: string | null;
  payment: "CASH" | "INSTALLMENTS";
  total: string;
  installments: number;
  installmentAmount: string | null; // parcelado: total/n
  savePerMonth: string | null; // à vista: quanto guardar por mês até o mês sugerido
  reason: string;
};

export type ResultadoPlano = {
  historyMonths: number;
  baseSlack: string | null;
  averageIncome: string | null;
  averageExpense: string | null;
  ceilingPercent: number;
  warning: string | null;
  months: MesDoPlano[]; // os 12 meses do horizonte
  suggestions: Sugestao[];
};

const centavos = (v: D) => v.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
const paraCima = (v: D) => v.toDecimalPlaces(2, Decimal.ROUND_UP);
const max0 = (v: D) => (v.gt(0) ? v : ZERO);

type Causa = { chave: "parcelas" | "pendentes" | "reserva" | "projetos"; valor: D };

export function planejarCompras(e: EntradaPlano): ResultadoPlano {
  const teto = Math.min(Math.max(Math.round(e.tetoPercent), 1), 100);
  const n = e.historico.length;
  const vazio = { historyMonths: n, ceilingPercent: teto, months: [], suggestions: [] };

  if (n === 0) {
    return {
      ...vazio,
      baseSlack: null,
      averageIncome: null,
      averageExpense: null,
      warning: "Ainda não há um mês completo de lançamentos para calcular a sua folga. Assim que o mês virar, as sugestões aparecem aqui.",
    };
  }

  const somaR = e.historico.reduce((s, h) => s.plus(h.receitas), ZERO);
  const somaD = e.historico.reduce((s, h) => s.plus(h.despesas), ZERO);
  const mediaR = centavos(somaR.div(n));
  const mediaD = centavos(somaD.div(n));
  const base = mediaR.minus(mediaD);
  const doHistorico = { baseSlack: base.toFixed(2), averageIncome: mediaR.toFixed(2), averageExpense: mediaD.toFixed(2) };

  const planejados = e.planejados ?? {};
  const temPlanejado = Object.keys(planejados).length > 0;

  if (base.lte(0) && !temPlanejado) {
    const periodo = n === 1 ? "No último mês completo" : `Nos últimos ${n} meses completos`;
    return {
      ...vazio,
      ...doHistorico,
      warning: `${periodo}, as despesas (média de ${emReais(mediaD)}) foram iguais ou maiores que as receitas (média de ${emReais(mediaR)}). Sem folga no mês, não dá para sugerir quando comprar. Reveja os gastos ou aumente a renda antes de planejar.`,
    };
  }

  // Folga de cada mês antes dos projetos
  const meses = Array.from({ length: MESES_OLHADOS }, (_, i) => somarMeses(e.mesInicial, i));
  let reservado = ZERO;
  const linhas = meses.map((mes) => {
    const c = e.compromissos[mes] ?? { parcelas: ZERO, pendentes: ZERO };
    const plano = planejados[mes];
    let reserva = ZERO;
    if (plano) {
      // Planejamento ativo: vale o aporte planejado (e ele conta no que já foi para a reserva)
      reserva = plano.reserva;
      reservado = reservado.plus(reserva);
    } else if (e.reserva && e.reserva.aporteMensal.gt(0) && reservado.lt(e.reserva.falta)) {
      reserva = Decimal.min(e.reserva.aporteMensal, e.reserva.falta.minus(reservado));
      reservado = reservado.plus(reserva);
    }
    const baseDoMes = plano ? plano.base : base;
    const folga = baseDoMes.minus(c.parcelas).minus(c.pendentes).minus(reserva);
    return { mes, base: baseDoMes, planejado: !!plano, parcelas: c.parcelas, pendentes: c.pendentes, reserva, folga, projetos: ZERO };
  });
  const restante = (i: number) => linhas[i].folga.minus(linhas[i].projetos);

  // O que mais apertou a folga num mês (para o motivo)
  const causaDoMes = (i: number): Causa | null => {
    const l = linhas[i];
    const causas: Causa[] = [
      { chave: "parcelas", valor: l.parcelas },
      { chave: "pendentes", valor: l.pendentes },
      { chave: "reserva", valor: l.reserva },
      { chave: "projetos", valor: l.projetos },
    ];
    const maior = causas.reduce((a, b) => (b.valor.gt(a.valor) ? b : a));
    return maior.valor.gt(0) ? maior : null;
  };
  const textoCausa = (c: Causa) =>
    c.chave === "parcelas"
      ? "parcelas já lançadas"
      : c.chave === "pendentes"
        ? "despesas agendadas"
        : c.chave === "reserva"
          ? `do aporte na reserva de emergência${e.reserva ? ` (${e.reserva.nome})` : ""}`
          : "projetos com prioridade maior";
  const porCausa = (c: Causa) => (c.chave === "reserva" ? "por causa " : "por causa de ");

  const suggestions: Sugestao[] = [];
  for (const p of e.projetos) {
    const total = centavos(p.total);
    const comum = { projectId: p.id, payment: p.pagamento, total: total.toFixed(2) };
    if (total.lte(0)) {
      suggestions.push({ ...comum, fits: false, month: null, monthLabel: null, installments: 1, installmentAmount: null, savePerMonth: null, reason: "Informe os itens ou um valor estimado para calcular." });
      continue;
    }

    if (p.pagamento === "INSTALLMENTS") {
      const np = Math.min(Math.max(p.parcelas, 1), MAX_PARCELAS);
      const parcela = paraCima(total.div(np));
      // A parcela cabe no mês j se for ≤ teto% do que sobrou da folga
      const cabe = (j: number) => parcela.times(100).lte(restante(j).times(teto));
      let inicio = -1;
      let primeiroAperto = -1;
      for (let m = 0; m < HORIZONTE && inicio < 0; m++) {
        let ok = true;
        for (let j = m; j < m + np; j++) {
          if (!cabe(j)) {
            ok = false;
            if (primeiroAperto < 0) primeiroAperto = j;
            break;
          }
        }
        if (ok) inicio = m;
      }
      const base2 = { ...comum, installments: np, installmentAmount: parcela.toFixed(2), savePerMonth: null };
      const parcelaTxt = `${np}x de ${emReais(parcela)}`;

      if (inicio < 0) {
        const c = primeiroAperto >= 0 ? causaDoMes(primeiroAperto) : null;
        const extra = c ? ` Em ${nomeDoMes(meses[primeiroAperto])} a folga fica apertada ${porCausa(c)}${textoCausa(c)}.` : "";
        suggestions.push({
          ...base2,
          fits: false,
          month: null,
          monthLabel: null,
          reason: `Não cabe nos próximos 12 meses: ${parcelaTxt} passa de ${teto}% da folga em algum dos meses.${extra} Tente mais parcelas ou um valor menor.`,
        });
        continue;
      }
      for (let j = inicio; j < inicio + np; j++) linhas[j].projetos = linhas[j].projetos.plus(parcela);

      let reason: string;
      if (inicio === 0) {
        reason = `${parcelaTxt} cabe em até ${teto}% da folga já a partir do mês que vem.`;
      } else {
        const c = primeiroAperto >= 0 ? causaDoMes(primeiroAperto) : null;
        const motivo = c
          ? `Em ${nomeDoMes(meses[primeiroAperto])} a folga fica apertada ${porCausa(c)}${textoCausa(c)}.`
          : `Antes disso a parcela passa de ${teto}% da folga.`;
        reason = `${motivo} A partir de ${nomeDoMes(meses[inicio])}, ${parcelaTxt} cabe em até ${teto}% da folga.`;
      }
      suggestions.push({ ...base2, fits: true, month: meses[inicio], monthLabel: nomeDoMes(meses[inicio]), reason });
      continue;
    }

    // À vista: junta a folga que sobra, mês a mês, até cobrir o total
    let juntado = ZERO;
    let fecha = -1;
    for (let k = 0; k < HORIZONTE; k++) {
      juntado = juntado.plus(max0(restante(k)));
      if (juntado.gte(total)) {
        fecha = k;
        break;
      }
    }
    const base3 = { ...comum, installments: 1, installmentAmount: null };
    if (fecha < 0) {
      suggestions.push({
        ...base3,
        fits: false,
        month: null,
        monthLabel: null,
        savePerMonth: null,
        reason: `Não cabe nos próximos 12 meses: com a folga que sobra dá para juntar ${emReais(juntado)} dos ${emReais(total)}.`,
      });
      continue;
    }
    // Pior mês do caminho (o que mais apertou), para explicar
    let pior = -1;
    let piorValor = ZERO;
    for (let k = 0; k <= fecha; k++) {
      const c = causaDoMes(k);
      if (c && c.valor.gt(piorValor)) {
        pior = k;
        piorValor = c.valor;
      }
    }
    // Reserva a folga desses meses para este projeto
    let falta = total;
    for (let k = 0; k <= fecha && falta.gt(0); k++) {
      const usar = Decimal.min(max0(restante(k)), falta);
      linhas[k].projetos = linhas[k].projetos.plus(usar);
      falta = falta.minus(usar);
    }
    const porMes = paraCima(total.div(fecha + 1));
    const quando = fecha === 0 ? "o valor já fecha no mês que vem" : `o valor fecha em ${nomeDoMes(meses[fecha])}`;
    let reason = `Guardando cerca de ${emReais(porMes)} por mês, ${quando}.`;
    if (fecha > 0 && pior >= 0) {
      const c = causaDoMes(pior)!;
      reason += ` Em ${nomeDoMes(meses[pior])} a folga fica menor ${porCausa(c)}${textoCausa(c)}.`;
    }
    suggestions.push({ ...base3, fits: true, month: meses[fecha], monthLabel: nomeDoMes(meses[fecha]), savePerMonth: porMes.toFixed(2), reason });
  }

  return {
    historyMonths: n,
    ...doHistorico,
    ceilingPercent: teto,
    warning: null,
    months: linhas.slice(0, HORIZONTE).map((l) => ({
      month: l.mes,
      planned: l.planejado,
      baseSlack: l.base.toFixed(2),
      installments: l.parcelas.toFixed(2),
      pending: l.pendentes.toFixed(2),
      reserve: l.reserva.toFixed(2),
      slack: l.folga.toFixed(2),
      projects: l.projetos.toFixed(2),
      free: l.folga.minus(l.projetos).toFixed(2),
    })),
    suggestions,
  };
}
