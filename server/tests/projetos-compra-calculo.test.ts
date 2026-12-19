import { describe, it, expect } from "vitest";
import { Prisma } from "@prisma/client";
import { planejarCompras, nomeDoMes, type EntradaPlano } from "../src/services/projetosCompra.js";
import { somarMeses } from "../src/lib/money.js";

// ─────────────────────────────────────────────
// Projetos de compra: cálculo puro do "melhor mês para comprar"
// ─────────────────────────────────────────────

const D = (v: string | number) => new Prisma.Decimal(v);
const ZEROD = D(0);
const INICIO = "2027-01";
const mes = (i: number) => somarMeses(INICIO, i);

// 3 meses com receitas 5.000 e despesas 4.000 → folga base 1.000
const historico = [0, 1, 2].map((i) => ({ mes: somarMeses("2026-10", i), receitas: D(5000), despesas: D(4000) }));

const entrada = (e: Partial<EntradaPlano>): EntradaPlano => ({
  mesInicial: INICIO,
  historico,
  compromissos: {},
  reserva: null,
  tetoPercent: 30,
  projetos: [],
  ...e,
});

const avista = (id: string, total: number) => ({ id, nome: id, total: D(total), pagamento: "CASH" as const, parcelas: 1 });
const parcelado = (id: string, total: number, parcelas: number) => ({ id, nome: id, total: D(total), pagamento: "INSTALLMENTS" as const, parcelas });

describe("melhor mês para comprar", () => {
  it("folga base = média das receitas − média das despesas dos meses completos", () => {
    const r = planejarCompras(entrada({ historico: [...historico.slice(0, 2), { mes: "2026-12", receitas: D(6500), despesas: D(4000) }] }));
    expect(r.warning).toBeNull();
    expect(r.historyMonths).toBe(3);
    expect(r.averageIncome).toBe("5500.00");
    expect(r.baseSlack).toBe("1500.00");
    expect(r.months).toHaveLength(12);
    expect(r.months[0]).toMatchObject({ month: INICIO, slack: "1500.00", free: "1500.00" });
  });

  it("à vista: junta a folga até cobrir o total e diz quanto guardar por mês", () => {
    const r = planejarCompras(entrada({ projetos: [avista("tv", 2500)] }));
    expect(r.suggestions[0]).toMatchObject({ fits: true, month: mes(2), monthLabel: nomeDoMes(mes(2)), savePerMonth: "833.34", installmentAmount: null });
    expect(r.suggestions[0].reason).toContain("Guardando cerca de R$ 833,34 por mês");
    expect(r.months.map((m) => m.projects).slice(0, 4)).toEqual(["1000.00", "1000.00", "500.00", "0.00"]);
  });

  it("à vista que cabe no mês que vem", () => {
    const r = planejarCompras(entrada({ projetos: [avista("cadeira", 800)] }));
    expect(r.suggestions[0]).toMatchObject({ month: INICIO, savePerMonth: "800.00" });
    expect(r.suggestions[0].reason).toContain("já fecha no mês que vem");
  });

  it("parcelado: primeiro mês em que a parcela fica no teto em todos os meses", () => {
    const r = planejarCompras(entrada({ projetos: [parcelado("geladeira", 1200, 4)] }));
    // 300 ≤ 30% de 1.000
    expect(r.suggestions[0]).toMatchObject({ fits: true, month: INICIO, installments: 4, installmentAmount: "300.00", savePerMonth: null });
    expect(r.months.slice(0, 5).map((m) => m.projects)).toEqual(["300.00", "300.00", "300.00", "300.00", "0.00"]);
  });

  it("parcelas de cartão já lançadas empurram o parcelado e aparecem no motivo", () => {
    const compromissos = { [mes(1)]: { parcelas: D(200), pendentes: D(0) } };
    const r = planejarCompras(entrada({ compromissos, projetos: [parcelado("geladeira", 1200, 4)] }));
    // Em mes(1) a folga é 800: 30% = 240 < 300. Só cabe começando em mes(2).
    expect(r.months[1].slack).toBe("800.00");
    expect(r.suggestions[0].month).toBe(mes(2));
    expect(r.suggestions[0].reason).toBe(
      `Em ${nomeDoMes(mes(1))} a folga fica apertada por causa de parcelas já lançadas. A partir de ${nomeDoMes(mes(2))}, 4x de R$ 300,00 cabe em até 30% da folga.`,
    );
  });

  it("despesas agendadas também descontam da folga do mês", () => {
    const compromissos = { [mes(0)]: { parcelas: D(0), pendentes: D(900) } };
    const r = planejarCompras(entrada({ compromissos, projetos: [avista("tv", 1500)] }));
    expect(r.months[0].slack).toBe("100.00");
    // 100 + 1.000 + 1.000 ≥ 1.500 → fecha em mes(2)
    expect(r.suggestions[0].month).toBe(mes(2));
    expect(r.suggestions[0].reason).toContain("despesas agendadas");
  });

  it("reserva de emergência: desconta o aporte até completar a falta", () => {
    const r = planejarCompras(entrada({ reserva: { nome: "Reserva", aporteMensal: D(500), falta: D(1200) }, projetos: [avista("sofá", 1500)] }));
    expect(r.months.slice(0, 4).map((m) => m.reserve)).toEqual(["500.00", "500.00", "200.00", "0.00"]);
    // 500 + 500 + 800 ≥ 1.500 → fecha em mes(2)
    expect(r.suggestions[0].month).toBe(mes(2));
    expect(r.suggestions[0].reason).toContain("reserva de emergência (Reserva)");
  });

  it("prioridade: o primeiro projeto consome a folga antes do segundo", () => {
    const r = planejarCompras(entrada({ projetos: [parcelado("notebook", 3000, 10), avista("bike", 1400)] }));
    expect(r.suggestions[0].month).toBe(INICIO);
    // Sobra 700/mês: 1.400 fecha em mes(1)
    expect(r.suggestions[1]).toMatchObject({ month: mes(1), savePerMonth: "700.00" });
    // Com o teto: o 2º parcelado não cabe enquanto o 1º ocupa a folga
    const r2 = planejarCompras(entrada({ projetos: [parcelado("a", 3000, 10), parcelado("b", 2400, 8)] }));
    expect(r2.suggestions[1].month).toBe(mes(10));
    expect(r2.suggestions[1].reason).toContain("projetos com prioridade maior");
  });

  it("não cabe nos próximos 12 meses", () => {
    const r = planejarCompras(entrada({ projetos: [avista("carro", 50000), parcelado("moto", 12000, 10)] }));
    expect(r.suggestions[0]).toMatchObject({ fits: false, month: null });
    expect(r.suggestions[0].reason).toContain("Não cabe nos próximos 12 meses");
    expect(r.suggestions[1]).toMatchObject({ fits: false, month: null, installmentAmount: "1200.00" });
  });

  it("folga base negativa ou zero: aviso em vez de datas", () => {
    const r = planejarCompras(entrada({ historico: [{ mes: "2026-12", receitas: D(3000), despesas: D(3200) }], projetos: [avista("tv", 100)] }));
    expect(r.baseSlack).toBe("-200.00");
    expect(r.suggestions).toEqual([]);
    expect(r.months).toEqual([]);
    expect(r.warning).toContain("No último mês completo");
  });

  it("sem mês completo de histórico: aviso", () => {
    const r = planejarCompras(entrada({ historico: [], projetos: [avista("tv", 100)] }));
    expect(r.baseSlack).toBeNull();
    expect(r.suggestions).toEqual([]);
    expect(r.warning).toContain("Ainda não há um mês completo");
  });

  it("teto configurável", () => {
    const r = planejarCompras(entrada({ tetoPercent: 50, projetos: [parcelado("geladeira", 2000, 4)] }));
    expect(r.ceilingPercent).toBe(50);
    expect(r.suggestions[0].month).toBe(INICIO);
  });
});

describe("melhor mês com planejamento ativo (Planejamento do mês/trimestre)", () => {
  it("mês planejado usa a folga planejada no lugar da base; os outros continuam com a base", () => {
    const sem = planejarCompras(entrada({ projetos: [parcelado("sofá", 450, 3)] }));
    expect(sem.suggestions[0].month).toBe(INICIO);
    expect(sem.months[0].planned).toBe(false);

    // Planejado: receitas − fixas − variáveis − objetivos = 400, reserva 100 → folga 300; 150 > 30% de 300
    const com = planejarCompras(entrada({ projetos: [parcelado("sofá", 450, 3)], planejados: { [INICIO]: { base: D(400), reserva: D(100) } } }));
    expect(com.months[0]).toMatchObject({ planned: true, baseSlack: "400.00", reserve: "100.00", slack: "300.00" });
    expect(com.months[1]).toMatchObject({ planned: false, baseSlack: "1000.00", slack: "1000.00" });
    expect(com.suggestions[0]).toMatchObject({ fits: true, month: mes(1) });
  });

  it("planejamento com folga maior adianta a compra e as parcelas/pendentes continuam descontadas", () => {
    const projetos = [parcelado("tv", 1200, 3)]; // 400/mês: precisa de folga ≥ 1.333,34
    const compromissos = { [INICIO]: { parcelas: D(100), pendentes: D(50) } };
    expect(planejarCompras(entrada({ projetos, compromissos })).suggestions[0].fits).toBe(false);
    const planejados = Object.fromEntries([0, 1, 2].map((i) => [mes(i), { base: D(1500), reserva: ZEROD }]));
    const r = planejarCompras(entrada({ projetos, compromissos, planejados }));
    expect(r.months[0]).toMatchObject({ slack: "1350.00", installments: "100.00", pending: "50.00" });
    expect(r.suggestions[0]).toMatchObject({ fits: true, month: INICIO });
  });

  it("reserva planejada conta no que já foi para a reserva de emergência", () => {
    const r = planejarCompras(entrada({ reserva: { nome: "Reserva", aporteMensal: D(200), falta: D(300) }, planejados: { [INICIO]: { base: D(1000), reserva: D(300) } } }));
    expect(r.months[0].reserve).toBe("300.00");
    expect(r.months[1].reserve).toBe("0.00"); // a meta já foi coberta no mês planejado
  });

  it("folga base negativa, mas com mês planejado: calcula em vez de só avisar", () => {
    const r = planejarCompras(entrada({ historico: [{ mes: "2026-12", receitas: D(3000), despesas: D(3200) }], projetos: [avista("tv", 100)], planejados: { [INICIO]: { base: D(500), reserva: ZEROD } } }));
    expect(r.warning).toBeNull();
    expect(r.suggestions[0]).toMatchObject({ fits: true, month: INICIO });
  });
});
