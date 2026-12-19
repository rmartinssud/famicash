import { useCallback, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { FaPlus, FaCartShopping, FaArrowUp, FaArrowDown, FaGear, FaCircleCheck, FaBoxArchive, FaPenToSquare, FaTrashCan, FaRotateLeft, FaTriangleExclamation, FaCalendarCheck } from "react-icons/fa6";
import AppLayout from "./AppLayout.jsx";
import BotaoAjuda from "./componentes/BotaoAjuda.jsx";
import Alternador from "./componentes/Alternador.jsx";
import Modal from "./componentes/Modal.jsx";
import FormProjetoCompra from "./componentes/FormProjetoCompra.jsx";
import { cartao, botaoIcone, botaoSecundario } from "./componentes/estilos.js";
import { classeCampo, SelectLimpo } from "./componentes/LinhasForm.jsx";
import { useMe } from "./useMe.js";
import Alerta from "../auth/Alerta.jsx";
import { api, enviarJson, formatarReais } from "../lib/api.js";

const formaDePagamento = (p) => (p.payment === "INSTALLMENTS" ? `Parcelado em ${p.installments}x` : "À vista");

// Linha "Melhor mês: março/2027 · 4x de R$ 375,00" + o motivo
function MelhorMes({ sugestao }) {
  if (!sugestao) return null;
  const valor = sugestao.installmentAmount ? `${sugestao.installments}x de ${formatarReais(sugestao.installmentAmount)}` : `à vista ${formatarReais(sugestao.total)}`;
  return (
    <div className={`mt-3 rounded-2xl p-3 text-sm ${sugestao.fits ? "bg-emerald-50 text-emerald-900" : "bg-amber-50 text-amber-900"}`}>
      <p className="flex items-start gap-2 font-bold">
        <FaCalendarCheck aria-hidden="true" className="mt-0.5 shrink-0" />
        {sugestao.fits ? (
          <span>
            Melhor mês: {sugestao.monthLabel} · {valor}
            {sugestao.savePerMonth && <span className="font-normal"> (guardar {formatarReais(sugestao.savePerMonth)}/mês)</span>}
          </span>
        ) : (
          <span>Não cabe nos próximos 12 meses</span>
        )}
      </p>
      <p className="mt-1 pl-6">{sugestao.reason}</p>
    </div>
  );
}

function CardProjeto({ projeto, ordem, sugestao, podeEditar, primeiro, ultimo, onSubir, onDescer, onEditar, onStatus, onApagar, ocupado }) {
  const planejado = projeto.status === "PLANNED";
  return (
    <li className="py-3">
      <div className="flex items-start gap-2">
        {planejado && podeEditar && (
          <div className="flex shrink-0 flex-col">
            <button type="button" disabled={primeiro || ocupado} onClick={onSubir} className={botaoIcone} aria-label={`Subir a prioridade de ${projeto.name}`}>
              <FaArrowUp aria-hidden="true" />
            </button>
            <button type="button" disabled={ultimo || ocupado} onClick={onDescer} className={botaoIcone} aria-label={`Descer a prioridade de ${projeto.name}`}>
              <FaArrowDown aria-hidden="true" />
            </button>
          </div>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            {planejado && <span className="rounded-full bg-soft px-2 py-0.5 text-xs font-bold text-primary">#{ordem}</span>}
            <h3 className="min-w-0 break-words font-heading text-lg font-bold text-slate-900">{projeto.name}</h3>
            {projeto.urgent && (
              <span className="inline-flex items-center gap-1 rounded-full bg-red-50 px-2 py-0.5 text-xs font-bold text-red-700">
                <FaTriangleExclamation aria-hidden="true" /> Urgente
              </span>
            )}
          </div>
          <p className="mt-1 text-slate-700">
            <strong className="text-slate-900">{formatarReais(projeto.total)}</strong> · {formaDePagamento(projeto)}
            {projeto.items.length > 0 && <span className="text-slate-500"> · {projeto.items.length === 1 ? "1 item" : `${projeto.items.length} itens`}</span>}
          </p>
          {projeto.description && <p className="mt-1 text-sm text-slate-500">{projeto.description}</p>}
          {planejado && <MelhorMes sugestao={sugestao} />}
          {projeto.status === "PURCHASED" && projeto.purchasedAt && <p className="mt-1 text-sm text-emerald-700">Comprado em {new Date(projeto.purchasedAt).toLocaleDateString("pt-BR")}</p>}

          {podeEditar && (
            <div className="mt-3 flex flex-wrap gap-2">
              {planejado && (
                <>
                  <button type="button" disabled={ocupado} onClick={() => onStatus("PURCHASED")} className="inline-flex min-h-11 items-center gap-2 rounded-full bg-primary px-4 text-sm font-bold text-white hover:bg-primary-dark disabled:opacity-60">
                    <FaCircleCheck aria-hidden="true" /> Marcar como comprado
                  </button>
                  <button type="button" disabled={ocupado} onClick={onEditar} className={`${botaoSecundario} text-sm`}>
                    <FaPenToSquare aria-hidden="true" /> Editar
                  </button>
                  <button type="button" disabled={ocupado} onClick={() => onStatus("ARCHIVED")} className={`${botaoSecundario} text-sm`}>
                    <FaBoxArchive aria-hidden="true" /> Arquivar
                  </button>
                </>
              )}
              {!planejado && (
                <>
                  <button type="button" disabled={ocupado} onClick={() => onStatus("PLANNED")} className={`${botaoSecundario} text-sm`}>
                    <FaRotateLeft aria-hidden="true" /> Voltar a planejar
                  </button>
                  <button type="button" disabled={ocupado} onClick={onApagar} className="inline-flex min-h-11 items-center gap-2 rounded-full px-4 text-sm font-bold text-red-700 hover:bg-red-50 disabled:opacity-60">
                    <FaTrashCan aria-hidden="true" /> Excluir
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </li>
  );
}

// Teto da parcela (% da folga) e qual objetivo é a reserva de emergência
function Configuracoes({ atual, onFechar, onSalvo }) {
  const [teto, setTeto] = useState(String(atual.ceilingPercent));
  const [reserva, setReserva] = useState(atual.emergencyGoal?.id ?? "");
  const [objetivos, setObjetivos] = useState([]);
  const [erro, setErro] = useState("");
  const [salvando, setSalvando] = useState(false);

  useEffect(() => {
    let ativo = true;
    api("/goals?status=ACTIVE")
      .then((r) => ativo && setObjetivos(r.goals))
      .catch((e) => ativo && setErro(e.message));
    return () => {
      ativo = false;
    };
  }, []);

  async function salvar(e) {
    e.preventDefault();
    const n = Number(teto);
    if (!Number.isInteger(n) || n < 5 || n > 100) return setErro("Use um teto de 5% a 100%.");
    setSalvando(true);
    setErro("");
    try {
      await api("/purchase-projects/settings", enviarJson("PUT", { ceilingPercent: n, emergencyGoalId: reserva || null }));
      onSalvo();
    } catch (falha) {
      setErro(falha.message);
      setSalvando(false);
    }
  }

  return (
    <Modal titulo="Configurar o planejamento" onFechar={onFechar}>
      <form onSubmit={salvar} noValidate className="space-y-5">
        <Alerta>{erro}</Alerta>
        <div>
          <label htmlFor="teto-parcela" className="block font-medium text-slate-800">
            Teto da parcela (% da folga do mês)
          </label>
          <div className="mt-1 flex items-center gap-2 rounded-2xl border border-slate-200 px-3">
            <input id="teto-parcela" type="number" inputMode="numeric" min={5} max={100} value={teto} onChange={(e) => setTeto(e.target.value)} className={classeCampo} />
            <span className="font-bold text-slate-500">%</span>
          </div>
          <p className="mt-1 text-sm text-slate-500">Uma compra parcelada só é sugerida quando a parcela cabe nesse pedaço da folga em todos os meses. Padrão: 30%.</p>
        </div>
        <div>
          <label htmlFor="reserva-emergencia" className="block font-medium text-slate-800">
            Reserva de emergência (opcional)
          </label>
          <div className="mt-1 rounded-2xl border border-slate-200 px-3">
            <SelectLimpo id="reserva-emergencia" value={reserva} onChange={(e) => setReserva(e.target.value)}>
              <option value="">Nenhuma</option>
              {objetivos.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
              {atual.emergencyGoal && !objetivos.some((g) => g.id === atual.emergencyGoal.id) && <option value={atual.emergencyGoal.id}>{atual.emergencyGoal.name}</option>}
            </SelectLimpo>
          </div>
          <p className="mt-1 text-sm text-slate-500">Enquanto o objetivo não chega à meta, o aporte mensal dele sai da folga antes das compras.</p>
        </div>
        <div className="flex justify-end">
          <button type="submit" disabled={salvando} className="inline-flex min-h-11 items-center rounded-full bg-primary px-6 font-bold text-white hover:bg-primary-dark disabled:opacity-60">
            {salvando ? "Salvando..." : "Salvar"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

// Resumo da folga (o que o cálculo usou)
function ResumoFolga({ plano }) {
  if (plano.warning) return <Alerta tipo="info" className="mt-4">{plano.warning}</Alerta>;
  const itens = [
    { rotulo: "Folga média por mês", valor: plano.baseSlack, cor: "text-emerald-700" },
    { rotulo: "Teto da parcela", texto: `${plano.ceilingPercent}% da folga`, cor: "text-slate-900" },
  ];
  return (
    <>
      <dl className="mt-4 grid grid-cols-2 gap-2 sm:gap-4">
        {itens.map((i) => (
          <div key={i.rotulo} className="min-w-0 rounded-2xl bg-white px-3 py-3 shadow-[0_20px_50px_-12px_rgba(70,79,163,0.2)] sm:px-5">
            <dt className="text-[11px] font-bold uppercase tracking-wider text-slate-500 sm:text-xs">{i.rotulo}</dt>
            <dd className={`mt-1 whitespace-nowrap text-sm font-bold sm:text-lg ${i.cor}`}>{i.texto ?? formatarReais(i.valor)}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-2 text-sm text-slate-500">
        Receitas menos despesas, em média, {plano.historyMonths === 1 ? "no último mês completo" : `nos últimos ${plano.historyMonths} meses completos`} (sem parcelas de compras parceladas).
        {plano.reserve && ` Reserva de emergência: ${formatarReais(plano.reserve.monthly)}/mês para ${plano.reserve.name}.`}
      </p>
      {plano.months.some((m) => m.planned) && (
        <p className="mt-1 text-sm text-slate-500">
          {plano.months.filter((m) => m.planned).length === 1 ? "Um mês tem" : `${plano.months.filter((m) => m.planned).length} meses têm`} planejamento ativo: nele{plano.months.filter((m) => m.planned).length === 1 ? "" : "s"} vale a folga planejada, não a média.{" "}
          <Link to="/app/planejamento" className="font-bold text-primary underline">
            Ver planejamento
          </Link>
        </p>
      )}
    </>
  );
}

// Tela "Projetos de compra": o que a família quer comprar, em ordem de prioridade, com o melhor mês de cada um
function ProjetosCompra() {
  const { erroMe, podeEditar } = useMe();
  const [busca, setBusca] = useSearchParams();
  const aba = ["PURCHASED", "ARCHIVED"].includes(busca.get("aba")) ? busca.get("aba") : "PLANNED";
  const [dados, setDados] = useState(null);
  const [plano, setPlano] = useState(null);
  const [erro, setErro] = useState("");
  const [form, setForm] = useState(null); // null | "novo" | projeto
  const [config, setConfig] = useState(false);
  const [ocupado, setOcupado] = useState(false);

  const carregar = useCallback(() => {
    setErro("");
    Promise.all([api(`/purchase-projects?status=${aba}`), aba === "PLANNED" ? api("/purchase-projects/plan") : Promise.resolve(null)])
      .then(([lista, p]) => {
        setDados({ ...lista, aba });
        if (p) setPlano(p);
      })
      .catch((e) => setErro(e.message));
  }, [aba]);

  useEffect(() => {
    carregar();
  }, [carregar]);

  const atual = dados?.aba === aba ? dados : null;
  const sugestoes = new Map((plano?.suggestions ?? []).map((s) => [s.projectId, s]));
  const abas = [
    { valor: "PLANNED", texto: "Planejados" },
    { valor: "PURCHASED", texto: "Comprados" },
    ...(dados?.counts.ARCHIVED || aba === "ARCHIVED" ? [{ valor: "ARCHIVED", texto: "Arquivados" }] : []),
  ];

  async function acao(fn) {
    setOcupado(true);
    setErro("");
    try {
      await fn();
      carregar();
    } catch (e) {
      setErro(e.message);
    } finally {
      setOcupado(false);
    }
  }

  const mover = (i, delta) =>
    acao(async () => {
      const ids = atual.projects.map((p) => p.id);
      [ids[i], ids[i + delta]] = [ids[i + delta], ids[i]];
      await api("/purchase-projects/reorder", enviarJson("POST", { ids }));
    });
  const mudarStatus = (p, status) => acao(() => api(`/purchase-projects/${p.id}/status`, enviarJson("POST", { status })));
  const apagar = (p) => {
    if (!window.confirm(`Excluir o projeto "${p.name}"? Não dá para desfazer.`)) return;
    acao(() => api(`/purchase-projects/${p.id}`, { method: "DELETE" }));
  };

  return (
    <AppLayout semBotaoNovo>
      <Alerta>{erroMe || erro}</Alerta>

      <div className="flex items-center gap-1">
        <h1 className="min-w-0 flex-1 font-heading text-2xl font-bold text-slate-900 md:text-4xl">Projetos de compra</h1>
        <BotaoAjuda artigo="projetos-de-compra" assunto="projetos de compra" />
        {podeEditar && plano && (
          <button type="button" onClick={() => setConfig(true)} className={botaoIcone} aria-label="Configurar o planejamento">
            <FaGear aria-hidden="true" className="text-lg" />
          </button>
        )}
      </div>

      <Alternador legenda="Situação dos projetos" nome="aba-projetos" esconderLegenda opcoes={abas} valor={aba} onMudar={(v) => setBusca({ aba: v }, { replace: true })} className="mt-4 max-w-md" />

      {aba === "PLANNED" && plano && atual?.projects.length > 0 && <ResumoFolga plano={plano} />}

      {!atual && !erro && (
        <p role="status" className="mt-6 text-slate-500">
          Carregando projetos...
        </p>
      )}

      {atual && atual.projects.length === 0 && (
        <section className={`${cartao} mt-6 text-center`}>
          <FaCartShopping aria-hidden="true" className="mx-auto text-4xl text-primary" />
          <h2 className="mt-3 font-heading text-xl font-bold text-slate-900">
            {aba === "PLANNED" ? "Nenhum projeto planejado" : aba === "PURCHASED" ? "Nada comprado ainda" : "Nenhum projeto arquivado"}
          </h2>
          {aba === "PLANNED" && (
            <p className="mx-auto mt-2 max-w-md text-slate-600">
              Liste o que a casa precisa comprar (uma geladeira, o quarto das crianças, um notebook), em ordem de prioridade. O app sugere o melhor mês para cada compra com base na sua folga.
            </p>
          )}
          {podeEditar && aba === "PLANNED" && (
            <button
              type="button"
              onClick={() => setForm("novo")}
              className="mt-5 inline-flex min-h-11 items-center gap-2 rounded-full bg-primary px-5 font-bold text-white hover:bg-primary-dark focus:outline-none focus-visible:ring-4 focus-visible:ring-primary/30"
            >
              <FaPlus aria-hidden="true" />
              Criar projeto
            </button>
          )}
        </section>
      )}

      {atual && atual.projects.length > 0 && (
        <section aria-label="Lista de projetos de compra" className={`${cartao} mt-6 !p-3 sm:!p-5`}>
          <ul className="divide-y divide-slate-100">
            {atual.projects.map((p, i) => (
              <CardProjeto
                key={p.id}
                projeto={p}
                ordem={i + 1}
                sugestao={sugestoes.get(p.id)}
                podeEditar={podeEditar}
                primeiro={i === 0}
                ultimo={i === atual.projects.length - 1}
                ocupado={ocupado}
                onSubir={() => mover(i, -1)}
                onDescer={() => mover(i, 1)}
                onEditar={() => setForm(p)}
                onStatus={(s) => mudarStatus(p, s)}
                onApagar={() => apagar(p)}
              />
            ))}
          </ul>
        </section>
      )}

      {podeEditar && (
        <button
          type="button"
          onClick={() => setForm("novo")}
          aria-label="Novo projeto de compra"
          className="fixed bottom-[calc(1rem+env(safe-area-inset-bottom))] right-4 z-50 flex h-14 w-14 items-center justify-center rounded-full bg-primary text-2xl text-white shadow-[0_12px_30px_-6px_rgba(70,79,163,0.7)] focus:outline-none focus-visible:ring-4 focus-visible:ring-primary/40 lg:bottom-8 lg:right-8"
        >
          <FaPlus aria-hidden="true" />
        </button>
      )}

      {form && (
        <FormProjetoCompra
          projeto={form === "novo" ? null : form}
          onFechar={() => setForm(null)}
          onSalvo={() => {
            setForm(null);
            if (aba !== "PLANNED") setBusca({ aba: "PLANNED" }, { replace: true });
            else carregar();
          }}
        />
      )}

      {config && plano && (
        <Configuracoes
          atual={plano.settings}
          onFechar={() => setConfig(false)}
          onSalvo={() => {
            setConfig(false);
            carregar();
          }}
        />
      )}
    </AppLayout>
  );
}

export default ProjetosCompra;
