import { formatarReais } from "../../lib/api.js";

// Barra de progresso total × meta de uma compra de mercado (verde, âmbar em 80%, vermelha em 100%)
function BarraMeta({ lista, compacta = false }) {
  if (!lista.budget) return null;
  const cor = lista.level === "estourou" ? "bg-red-500" : lista.level === "perto" ? "bg-amber-500" : "bg-emerald-500";
  const largura = Math.min(100, lista.percent ?? 0);
  return (
    <div className={compacta ? "mt-2" : "mt-3"}>
      <div
        role="progressbar"
        aria-label="Gasto em relação à meta"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={largura}
        className="h-2.5 w-full overflow-hidden rounded-full bg-slate-100"
      >
        <div className={`h-full rounded-full transition-all ${cor}`} style={{ width: `${largura}%` }} />
      </div>
      <p className={`mt-1 text-xs font-medium ${lista.level === "estourou" ? "text-red-700" : lista.level === "perto" ? "text-amber-700" : "text-slate-500"}`}>
        {lista.percent}% da meta de {formatarReais(lista.budget)}
      </p>
    </div>
  );
}

export default BarraMeta;
