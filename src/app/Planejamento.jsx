import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { FaPlus, FaCalendarCheck, FaChevronRight, FaLock } from "react-icons/fa6";
import AppLayout from "./AppLayout.jsx";
import BotaoAjuda from "./componentes/BotaoAjuda.jsx";
import Alternador from "./componentes/Alternador.jsx";
import Modal from "./componentes/Modal.jsx";
import { cartao } from "./componentes/estilos.js";
import { SelectLimpo } from "./componentes/LinhasForm.jsx";
import { useMe } from "./useMe.js";
import Alerta from "../auth/Alerta.jsx";
import { api, enviarJson, formatarReais } from "../lib/api.js";
import SeloPlanejamento from "./componentes/SeloPlanejamento.jsx";
import { nomeDoMes, somarMeses } from "../lib/planejamento.js";

// Criar: mensal ou trimestral, mês inicial (do mês atual até 12 meses à frente)
function NovoPlanejamento({ mesAtual, trimestral, nomePlano, onFechar }) {
  const navigate = useNavigate();
  const [tipo, setTipo] = useState("MONTHLY");
  const [inicio, setInicio] = useState(mesAtual);
  const [erro, setErro] = useState("");
  const [salvando, setSalvando] = useState(false);
  const meses = Array.from({ length: 13 }, (_, i) => somarMeses(mesAtual, i));

  async function criar(e) {
    e.preventDefault();
    setSalvando(true);
    setErro("");
    try {
      const p = await api("/period-plans", enviarJson("POST", { period: tipo, startMonth: inicio, suggest: true }));
      navigate(`/app/planejamento/${p.id}`);
    } catch (falha) {
      setErro(falha.detalhes?.startMonth?.[0] ?? falha.message);
      setSalvando(false);
    }
  }

  return (
    <Modal titulo="Novo planejamento" onFechar={onFechar}>
      <form onSubmit={criar} noValidate className="space-y-5">
        <Alerta>{erro}</Alerta>
        <Alternador
          legenda="Período"
          nome="tipo-planejamento"
          opcoes={[
            { valor: "MONTHLY", texto: "Mensal" },
            { valor: "QUARTERLY", texto: "Trimestral" },
          ]}
          valor={tipo}
          onMudar={setTipo}
        />
        {tipo === "QUARTERLY" && !trimestral && (
          <p className="flex items-start gap-2 rounded-2xl bg-amber-50 p-3 text-sm text-amber-900">
            <FaLock aria-hidden="true" className="mt-0.5 shrink-0" />
            No plano {nomePlano}, o planejamento é só mensal. O trimestral está nos planos Família e Família+ (veja em Meu plano).
          </p>
        )}
        <div>
          <label htmlFor="mes-inicial" className="block font-medium text-slate-800">
            {tipo === "QUARTERLY" ? "Mês inicial (3 meses seguidos)" : "Mês"}
          </label>
          <div className="mt-1 rounded-2xl border border-slate-200 px-3">
            <SelectLimpo id="mes-inicial" value={inicio} onChange={(e) => setInicio(e.target.value)}>
              {meses.map((m) => (
                <option key={m} value={m}>
                  {tipo === "QUARTERLY" ? `${nomeDoMes(m)} a ${nomeDoMes(somarMeses(m, 2))}` : nomeDoMes(m)}
                </option>
              ))}
            </SelectLimpo>
          </div>
          <p className="mt-1 text-sm text-slate-500">O app já preenche uma sugestão com a média dos últimos 3 meses. Você ajusta tudo antes de ativar.</p>
        </div>
        <div className="flex justify-end">
          <button type="submit" disabled={salvando || (tipo === "QUARTERLY" && !trimestral)} className="inline-flex min-h-11 items-center rounded-full bg-primary px-6 font-bold text-white hover:bg-primary-dark disabled:opacity-60">
            {salvando ? "Criando..." : "Criar planejamento"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

// Tela "Planejamento": lista dos planejamentos do espaço com a folga prevista de cada mês
function Planejamento() {
  const { erroMe, podeEditar } = useMe();
  const [dados, setDados] = useState(null);
  const [erro, setErro] = useState("");
  const [novo, setNovo] = useState(false);

  const carregar = useCallback(() => {
    setErro("");
    api("/period-plans")
      .then(setDados)
      .catch((e) => setErro(e.message));
  }, []);

  useEffect(() => {
    carregar();
  }, [carregar]);

  return (
    <AppLayout semBotaoNovo>
      <Alerta>{erroMe || erro}</Alerta>

      <div className="flex items-center gap-1">
        <h1 className="min-w-0 flex-1 font-heading text-2xl font-bold text-slate-900 md:text-4xl">Planejamento</h1>
        <BotaoAjuda artigo="planejamento" assunto="planejamento do mês e do trimestre" />
      </div>
      <p className="mt-1 text-slate-600">Planeje receitas, gastos, reserva e objetivos do mês ou do trimestre e acompanhe o previsto × realizado.</p>

      {!dados && !erro && (
        <p role="status" className="mt-6 text-slate-500">
          Carregando planejamentos...
        </p>
      )}

      {dados && dados.plans.length === 0 && (
        <section className={`${cartao} mt-6 text-center`}>
          <FaCalendarCheck aria-hidden="true" className="mx-auto text-4xl text-primary" />
          <h2 className="mt-3 font-heading text-xl font-bold text-slate-900">Nenhum planejamento ainda</h2>
          <p className="mx-auto mt-2 max-w-md text-slate-600">
            Crie um planejamento mensal{dados.limits.quarterly ? " ou trimestral" : ""}. O app sugere os valores com a média dos últimos 3 meses e soma sozinho as parcelas que já estão lançadas.
          </p>
          {podeEditar && (
            <button type="button" onClick={() => setNovo(true)} className="mt-5 inline-flex min-h-11 items-center gap-2 rounded-full bg-primary px-5 font-bold text-white hover:bg-primary-dark focus:outline-none focus-visible:ring-4 focus-visible:ring-primary/30">
              <FaPlus aria-hidden="true" />
              Criar planejamento
            </button>
          )}
        </section>
      )}

      {dados && dados.plans.length > 0 && (
        <section aria-label="Planejamentos" className={`${cartao} mt-6 !p-3 sm:!p-5`}>
          <ul className="divide-y divide-slate-100">
            {dados.plans.map((p) => (
              <li key={p.id}>
                <Link to={`/app/planejamento/${p.id}`} className="flex items-center gap-3 rounded-2xl p-3 hover:bg-soft focus:outline-none focus-visible:ring-4 focus-visible:ring-primary/30">
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="font-heading text-lg font-bold capitalize text-slate-900">{p.label}</span>
                      <span className="text-sm text-slate-500">{p.period === "QUARTERLY" ? "Trimestral" : "Mensal"}</span>
                      <SeloPlanejamento status={p.status} />
                    </span>
                    <span className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm">
                      {p.slack.map((m) => (
                        <span key={m.month} className="min-w-0 text-slate-600">
                          <span className="capitalize">{m.label.split("/")[0]}</span>: folga{" "}
                          <strong className={`whitespace-nowrap ${m.negative ? "text-red-700" : "text-emerald-700"}`}>{formatarReais(m.planned)}</strong>
                          {m.realized != null && <span className="whitespace-nowrap text-slate-500"> (real {formatarReais(m.realized)})</span>}
                        </span>
                      ))}
                    </span>
                  </span>
                  <FaChevronRight aria-hidden="true" className="shrink-0 text-slate-400" />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {dados && dados.limits.activeLimit != null && (
        <p className="mt-4 text-sm text-slate-500">
          No plano {dados.limits.planName}: {dados.limits.activeLimit === 1 ? "1 planejamento ativo por vez" : `${dados.limits.activeLimit} ativos por vez`}
          {dados.limits.quarterly ? "." : ", só mensal."}{" "}
          <Link to="/app/plano" className="font-bold text-primary underline">
            Meu plano
          </Link>
        </p>
      )}

      {podeEditar && dados && (
        <button
          type="button"
          onClick={() => setNovo(true)}
          aria-label="Novo planejamento"
          className="fixed bottom-[calc(1rem+env(safe-area-inset-bottom))] right-4 z-50 flex h-14 w-14 items-center justify-center rounded-full bg-primary text-2xl text-white shadow-[0_12px_30px_-6px_rgba(70,79,163,0.7)] focus:outline-none focus-visible:ring-4 focus-visible:ring-primary/40 lg:bottom-8 lg:right-8"
        >
          <FaPlus aria-hidden="true" />
        </button>
      )}

      {novo && dados && <NovoPlanejamento mesAtual={dados.currentMonth} trimestral={dados.limits.quarterly} nomePlano={dados.limits.planName} onFechar={() => setNovo(false)} />}
    </AppLayout>
  );
}

export default Planejamento;
