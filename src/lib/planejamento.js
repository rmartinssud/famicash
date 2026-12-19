// Planejamento do mês e do trimestre: utilidades da tela (mesmas regras do servidor,
// server/src/services/planejamento.ts)

const NOMES_MES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];

// "2027-03" → "março/2027"
export function nomeDoMes(mes) {
  const [ano, m] = mes.split("-").map(Number);
  return `${NOMES_MES[m - 1]}/${ano}`;
}

// somarMeses("2026-12", 1) → "2027-01"
export function somarMeses(mes, n) {
  const [ano, m] = mes.split("-").map(Number);
  const d = new Date(Date.UTC(ano, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

// Folga prevista = receitas − (fixas + variáveis + parcelas + reserva + objetivos + projetos), em centavos
export function folgaEmCentavos({ receitas, fixas, variaveis, parcelas, reserva, objetivos, projetos }) {
  return receitas - fixas - variaveis - parcelas - reserva - objetivos - projetos;
}
