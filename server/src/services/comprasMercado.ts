import { Prisma } from "@prisma/client";
import { ZERO } from "../lib/money.js";
import type { DadosCupom } from "./whatsapp/ia.js";

// ─────────────────────────────────────────────
// Compras de mercado: cálculos puros (sem banco).
// - Preço da linha com atacado: qtd >= mínimo ? qtd × atacado : qtd × unitário.
// - Item planejado (sem preço) vale 0 no total e aparece como "a comprar".
// - Conferência do cupom: compara o que o caixa cobrou com os itens com preço da lista.
// ─────────────────────────────────────────────

type ItemPreco = {
  price: Prisma.Decimal | null;
  quantity: Prisma.Decimal;
  wholesalePrice: Prisma.Decimal | null;
  wholesaleMinQty: Prisma.Decimal | null;
};

export function precoDoItem(i: ItemPreco) {
  if (!i.price) return { pending: true, unitPrice: null, wholesaleApplied: false, total: ZERO, hint: null };
  const temAtacado = !!(i.wholesalePrice && i.wholesaleMinQty && i.wholesaleMinQty.gt(1));
  const aplica = temAtacado && i.quantity.gte(i.wholesaleMinQty!);
  const unitPrice = aplica ? i.wholesalePrice! : i.price;
  const total = unitPrice.times(i.quantity).toDecimalPlaces(2);
  // Dica "Leve mais N e pague R$ X cada": quando falta pouco para o mínimo (até 2 un ou metade do mínimo)
  let hint: { missing: string; price: string } | null = null;
  if (temAtacado && !aplica) {
    const falta = i.wholesaleMinQty!.minus(i.quantity);
    const perto = Prisma.Decimal.max(2, i.wholesaleMinQty!.div(2));
    if (falta.lte(perto)) hint = { missing: falta.toDecimalPlaces(3).toString(), price: i.wholesalePrice!.toFixed(2) };
  }
  return { pending: false, unitPrice, wholesaleApplied: aplica, total, hint };
}

export const totalDosItens = (itens: ItemPreco[]) => itens.reduce((s, i) => s.plus(precoDoItem(i).total), ZERO);

// ── Conferência do cupom ──────────────────────

export type ItemConferido = { id: string; name: string; quantity: Prisma.Decimal; total: Prisma.Decimal };

export type Diferenca = {
  kind: "preco" | "quantidade" | "fora_da_lista" | "nao_cobrado";
  name: string; // nome na lista (ou no cupom, se fora da lista)
  receiptName: string | null;
  expectedQty: string | null;
  chargedQty: string | null;
  expected: string | null; // total esperado pela lista
  charged: string | null; // total cobrado no cupom
  difference: string; // cobrado − esperado (positivo = pagou a mais)
  contested?: boolean; // "Não comprei": fica para contestar no balcão
};

export type ResultadoConferencia = {
  receiptTotal: string;
  listTotal: string;
  difference: string; // cupom − lista
  itemsRead: number;
  matched: number;
  ok: boolean;
  differences: Diferenca[];
  itemsSum?: string; // soma dos itens lidos no cupom (compara com o total impresso)
  adjustment?: string; // ajuste aplicado para a lista bater com o valor pago (+ ou −)
  unexplained?: string; // parte da diferença que nenhum item explica (calculada ao mostrar)
  unexplainedHint?: "leitura" | "arredondamento" | null;
};

// "ARROZ T.J. 5KG" → ["arroz", "5kg"]: sem acento, minúsculo, palavras com 3+ letras (ou com número)
function palavras(nome: string) {
  return nome
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, " ")
    .split(/\s+/)
    .filter((p) => p.length >= 3 || /\d/.test(p));
}

// Reserva: casa pelo nome quando a IA não casou (pelo menos metade das palavras do menor nome)
export function parecidos(a: string, b: string) {
  const pa = palavras(a);
  const pb = new Set(palavras(b));
  if (!pa.length || !pb.size) return 0;
  const comuns = pa.filter((p) => pb.has(p) || [...pb].some((q) => q.length >= 4 && p.length >= 4 && (q.startsWith(p) || p.startsWith(q)))).length;
  return comuns / Math.min(pa.length, pb.size);
}

const D = (v: string | null | undefined) => new Prisma.Decimal(v ?? 0);
const TOLERANCIA = new Prisma.Decimal("0.01");

export function compararCupom(lista: ItemConferido[], cupom: DadosCupom): ResultadoConferencia {
  const porId = new Map(lista.map((i) => [i.id, i]));
  const cobrado = new Map<string, { qtd: Prisma.Decimal; total: Prisma.Decimal; nomes: string[] }>();
  const fora: DadosCupom["itens"] = [];

  for (const c of cupom.itens) {
    let id = c.itemId && porId.has(c.itemId) ? c.itemId : null;
    if (!id) {
      // Melhor item da lista ainda não casado com nome parecido
      let melhor = 0;
      for (const i of lista) {
        if (cobrado.has(i.id)) continue;
        const s = parecidos(c.nome, i.name);
        if (s >= 0.5 && s > melhor) [melhor, id] = [s, i.id];
      }
    }
    if (!id) {
      fora.push(c);
      continue;
    }
    const acc = cobrado.get(id) ?? { qtd: new Prisma.Decimal(0), total: new Prisma.Decimal(0), nomes: [] };
    acc.qtd = acc.qtd.plus(D(c.quantidade));
    acc.total = acc.total.plus(D(c.total));
    acc.nomes.push(c.nome);
    cobrado.set(id, acc);
  }

  const diferencas: Diferenca[] = [];
  for (const i of lista) {
    const c = cobrado.get(i.id);
    if (!c) {
      diferencas.push({ kind: "nao_cobrado", name: i.name, receiptName: null, expectedQty: i.quantity.toString(), chargedQty: null, expected: i.total.toFixed(2), charged: null, difference: i.total.neg().toFixed(2) });
      continue;
    }
    const dif = c.total.minus(i.total);
    const qtdDif = c.qtd.minus(i.quantity).abs().gt("0.001");
    if (!qtdDif && dif.abs().lte(TOLERANCIA)) continue;
    diferencas.push({
      kind: qtdDif ? "quantidade" : "preco",
      name: i.name,
      receiptName: c.nomes.join(" + "),
      expectedQty: i.quantity.toString(),
      chargedQty: c.qtd.toDecimalPlaces(3).toString(),
      expected: i.total.toFixed(2),
      charged: c.total.toFixed(2),
      difference: dif.toFixed(2),
    });
  }
  for (const c of fora) {
    diferencas.push({ kind: "fora_da_lista", name: c.nome, receiptName: c.nome, expectedQty: null, chargedQty: c.quantidade, expected: null, charged: D(c.total).toFixed(2), difference: D(c.total).toFixed(2) });
  }

  const listTotal = lista.reduce((s, i) => s.plus(i.total), ZERO);
  const somaCupom = cupom.itens.reduce((s, c) => s.plus(D(c.total)), ZERO);
  const receiptTotal = cupom.total ? D(cupom.total) : somaCupom;
  const difference = receiptTotal.minus(listTotal);
  return {
    receiptTotal: receiptTotal.toFixed(2),
    listTotal: listTotal.toFixed(2),
    difference: difference.toFixed(2),
    itemsRead: cupom.itens.length,
    matched: cobrado.size,
    ok: diferencas.length === 0 && difference.abs().lte(TOLERANCIA),
    differences: diferencas,
    itemsSum: somaCupom.toFixed(2),
  };
}

// Total da lista muda depois da conferência (item esquecido adicionado, preço corrigido):
// recalcula a diferença com os itens de agora, mantendo o total do cupom.
// itensComPreco = total dos itens com preço; o ajuste (se aplicado) entra no total da lista.
export function atualizarConferencia(c: ResultadoConferencia, itensComPreco: Prisma.Decimal): ResultadoConferencia {
  const listTotal = itensComPreco.plus(D(c.adjustment));
  const difference = D(c.receiptTotal).minus(listTotal);
  // O que os itens com diferença explicam; o resto não tem item (arredondamento, desconto, item não lido)
  const explicado = c.differences.reduce((s, d) => s.plus(D(d.difference)), ZERO);
  const resto = difference.minus(explicado);
  const semItem = resto.abs().gte(TOLERANCIA);
  const leitura = c.itemsSum != null && D(c.itemsSum).minus(D(c.receiptTotal)).abs().gte(TOLERANCIA);
  return {
    ...c,
    listTotal: listTotal.toFixed(2),
    difference: difference.toFixed(2),
    unexplained: semItem ? resto.toFixed(2) : "0.00",
    unexplainedHint: semItem ? (leitura ? "leitura" : "arredondamento") : null,
    ok: c.differences.length === 0 && difference.abs().lt(TOLERANCIA),
  };
}

// Ajuste para a lista bater com o valor pago: soma a parte sem item ao ajuste já aplicado
export function ajusteParaBater(c: ResultadoConferencia, itensComPreco: Prisma.Decimal) {
  const atual = atualizarConferencia(c, itensComPreco);
  return D(c.adjustment).plus(D(atual.unexplained));
}

export const ajusteDaConferencia = (c: unknown) => D((c as ResultadoConferencia | null)?.adjustment);

// Item da lista a partir de uma linha "fora da lista" do cupom (sacola, item esquecido)
export function itemDoCupom(d: Diferenca) {
  const total = D(d.charged);
  const q = D(d.chargedQty && Number(d.chargedQty) > 0 ? d.chargedQty : "1");
  const unit = total.div(q).toDecimalPlaces(2);
  // Preço por unidade só quando fecha o total no centavo; senão 1 × total (ex.: peso quebrado)
  if (unit.gt(0) && unit.times(q).toDecimalPlaces(2).equals(total)) return { name: d.name.slice(0, 80), price: unit, quantity: q.toDecimalPlaces(3) };
  return { name: d.name.slice(0, 80), price: total, quantity: new Prisma.Decimal(1) };
}
