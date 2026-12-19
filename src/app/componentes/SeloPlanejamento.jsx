// Selo da situação do planejamento: Rascunho, Ativo ou Encerrado
const SELOS = {
  DRAFT: ["Rascunho", "bg-slate-100 text-slate-700"],
  ACTIVE: ["Ativo", "bg-emerald-100 text-emerald-800"],
  CLOSED: ["Encerrado", "bg-soft text-primary"],
};

function SeloPlanejamento({ status }) {
  const [texto, cor] = SELOS[status] ?? SELOS.DRAFT;
  return <span className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-bold ${cor}`}>{texto}</span>;
}

export default SeloPlanejamento;
