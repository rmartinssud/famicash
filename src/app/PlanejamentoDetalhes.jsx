import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { FaArrowLeft, FaWandMagicSparkles, FaCirclePlay, FaCircleStop, FaTrashCan, FaFloppyDisk, FaXmark, FaTriangleExclamation, FaLock } from "react-icons/fa6";
import AppLayout from "./AppLayout.jsx";
import BotaoAjuda from "./componentes/BotaoAjuda.jsx";
import Alternador from "./componentes/Alternador.jsx";
import IconeCategoria from "./componentes/IconeCategoria.jsx";
import SeloPlanejamento from "./componentes/SeloPlanejamento.jsx";
import { cartao, botaoIcone, botaoSecundario } from "./componentes/estilos.js";
import { SelectLimpo } from "./componentes/LinhasForm.jsx";
import { useMe } from "./useMe.js";
import Alerta from "../auth/Alerta.jsx";
import { api, enviarJson, formatarReais } from "../lib/api.js";
import { mascarar, paraApi, paraCampo, centavosDe } from "../lib/dinheiro.js";
import { folgaEmCentavos } from "../lib/planejamento.js";

const reais = (centavos) => formatarReais(centavos / 100);
let proximaChave = 0;
const SECOES = [
  { kind: "INCOME", chaveApi: "income", titulo: "Receitas previstas", tipo: "INCOME", receita: true },
  { kind: "FIXED", chaveApi: "fixed", titulo: "Despesas fixas", tipo: "EXPENSE", dica: "Repetidas e fixas mensais" },
  { kind: "VARIABLE", chaveApi: "variable", titulo: "Despesas variáveis", tipo: "EXPENSE", dica: "Usa a meta do orçamento da categoria quando existe" },
];

// Detalhe da API → estado editável (só as linhas planejadas; o "fora do plano" é só leitura)
function doServidor(d) {
  const meses = {};
  for (const m of d.months) {
    const linhas = (s) => s.lines.filter((l) => !l.unplanned).map((l) => ({ chave: ++proximaChave, categoryId: l.categoryId, goalId: l.goalId, valor: paraCampo(l.planned) }));
    meses[m.month] = { INCOME: linhas(m.income), FIXED: linhas(m.fixed), VARIABLE: linhas(m.variable), GOAL: linhas(m.goals), RESERVE: paraCampo(m.reserve.planned) };
  }
  return { reserveGoalId: d.reserveGoalId ?? "", meses };
}

// Depois de salvar/atualizar, mantém a ordem (e as chaves, para os campos não perderem o foco) que o
// editor já mostrava; linhas novas vão para o fim. A ordem por valor só vale ao carregar a tela.
function manterOrdem(anterior, novo) {
  if (!anterior) return novo;
  const id = (l) => l.goalId ?? l.categoryId ?? "";
  const meses = {};
  for (const [mes, m] of Object.entries(novo.meses)) {
    const antes = anterior.meses[mes];
    if (!antes) {
      meses[mes] = m;
      continue;
    }
    const ordenar = (kind) => {
      const pos = new Map(antes[kind].map((l, i) => [id(l), i]));
      return [...m[kind]]
        .sort((a, b) => (pos.get(id(a)) ?? Infinity) - (pos.get(id(b)) ?? Infinity))
        .map((l) => {
          const velho = antes[kind].find((x) => id(x) === id(l));
          return velho ? { ...l, chave: velho.chave } : l;
        });
    };
    meses[mes] = { ...m, INCOME: ordenar("INCOME"), FIXED: ordenar("FIXED"), VARIABLE: ordenar("VARIABLE"), GOAL: ordenar("GOAL") };
  }
  return { ...novo, meses };
}

function paraLinhas(estado) {
  const lines = [];
  for (const [month, m] of Object.entries(estado.meses)) {
    for (const kind of ["INCOME", "FIXED", "VARIABLE"]) for (const l of m[kind]) lines.push({ month, kind, categoryId: l.categoryId, amount: paraApi(l.valor) || "0" });
    for (const l of m.GOAL) lines.push({ month, kind: "GOAL", goalId: l.goalId, amount: paraApi(l.valor) || "0" });
    lines.push({ month, kind: "RESERVE", amount: paraApi(m.RESERVE) || "0" });
  }
  return lines;
}

const soma = (linhas) => linhas.reduce((s, l) => s + centavosDe(l.valor), 0);

// Barra de previsto × realizado (como nos Orçamentos)
function Barra({ previsto, realizado, receita = false, rotulo }) {
  if (realizado == null) return null;
  const p = Number(previsto);
  const r = Number(realizado);
  const pct = p > 0 ? (r / p) * 100 : r > 0 ? 100 : 0;
  const cor = receita ? "#059669" : pct > 100 ? "#dc2626" : pct >= 85 ? "#d97706" : "#464fa3";
  return (
    <div className="mt-1">
      <div className="flex justify-between gap-2 text-xs text-slate-500">
        <span className="min-w-0">
          Realizado <strong className="text-slate-700">{formatarReais(r)}</strong>
        </span>
        <span>{Math.floor(pct)}%</span>
      </div>
      <div role="progressbar" aria-label={`Realizado de ${rotulo}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(Math.round(pct), 100)} className="mt-0.5 h-2 overflow-hidden rounded-full bg-slate-100">
        <div className="h-full rounded-full" style={{ width: `${Math.min(pct, 100)}%`, backgroundColor: cor }} />
      </div>
    </div>
  );
}

function CampoValor({ id, rotulo, valor, onMudar, editavel }) {
  return (
    <div className="flex w-32 shrink-0 items-center gap-1 rounded-xl border sm:w-40 border-slate-200 px-2 focus-within:ring-4 focus-within:ring-primary/20">
      <span className="text-sm text-slate-400" aria-hidden="true">
        R$
      </span>
      <input
        id={id}
        aria-label={rotulo}
        inputMode="numeric"
        disabled={!editavel}
        value={valor}
        placeholder="0,00"
        onChange={(e) => onMudar(mascarar(e.target.value))}
        className="w-full min-w-0 bg-transparent py-1.5 text-right text-slate-900 focus:outline-none disabled:text-slate-500"
      />
    </div>
  );
}

function Total({ titulo, centavos, realizado, receita }) {
  return (
    <div className="mt-2 flex items-baseline justify-between gap-2 border-t border-slate-100 pt-2 text-sm">
      <span className="min-w-0 font-bold text-slate-700">{titulo}</span>
      <span className="shrink-0 whitespace-nowrap text-right">
        <strong className={receita ? "text-emerald-700" : "text-slate-900"}>{reais(centavos)}</strong>
        {realizado != null && <span className="block text-xs text-slate-500">real {formatarReais(realizado)}</span>}
      </span>
    </div>
  );
}

// Uma seção de categorias (receitas, fixas ou variáveis) de um mês
function SecaoCategorias({ secao, mes, linhas, servidor, categorias, editavel, onMudar }) {
  const usadas = new Set(linhas.map((l) => l.categoryId ?? ""));
  const opcoes = categorias.filter((c) => c.type === secao.tipo && !c.parentId && !usadas.has(c.id));
  const doServidor = (categoryId) => servidor.lines.find((l) => l.categoryId === categoryId);
  const nome = (categoryId) => categorias.find((c) => c.id === categoryId) ?? { name: "Sem categoria", color: "#94a3b8" };
  const foraDoPlano = servidor.lines.filter((l) => l.unplanned && !usadas.has(l.categoryId ?? ""));

  return (
    <section aria-label={`${secao.titulo} de ${mes}`} className="mt-5">
      <h3 className="font-heading font-bold text-slate-900">{secao.titulo}</h3>
      {secao.dica && <p className="text-xs text-slate-500">{secao.dica}</p>}
      <ul className="mt-2 space-y-3">
        {linhas.map((l) => {
          const c = nome(l.categoryId);
          const s = doServidor(l.categoryId);
          return (
            <li key={l.chave}>
              <div className="flex items-center gap-2">
                <IconeCategoria categoria={c} tamanho="h-8 w-8 text-sm" />
                <span className="min-w-0 flex-1 truncate text-slate-800">{c.name}</span>
                <CampoValor id={`v-${l.chave}`} rotulo={`${secao.titulo}: ${c.name} em ${mes}`} valor={l.valor} editavel={editavel} onMudar={(v) => onMudar(linhas.map((x) => (x.chave === l.chave ? { ...x, valor: v } : x)))} />
                {editavel && (
                  <button type="button" className={`${botaoIcone} !h-9 !w-9`} aria-label={`Tirar ${c.name}`} onClick={() => onMudar(linhas.filter((x) => x.chave !== l.chave))}>
                    <FaXmark aria-hidden="true" />
                  </button>
                )}
              </div>
              {s && <Barra previsto={paraApi(l.valor) || 0} realizado={s.realized} receita={secao.receita} rotulo={c.name} />}
            </li>
          );
        })}
        {foraDoPlano.map((l) => (
          <li key={`fora-${l.categoryId}`} className="opacity-80">
            <div className="flex items-center gap-2">
              <IconeCategoria categoria={l} tamanho="h-8 w-8 text-sm" />
              <span className="min-w-0 flex-1 truncate text-slate-700">{l.name}</span>
              <span className="shrink-0 rounded-full bg-amber-50 px-2 py-0.5 text-xs font-bold text-amber-800">fora do plano</span>
              <strong className="shrink-0 whitespace-nowrap text-slate-800">{formatarReais(l.realized)}</strong>
            </div>
          </li>
        ))}
      </ul>
      {editavel && opcoes.length > 0 && (
        <div className="mt-2 rounded-xl border border-dashed border-slate-300 px-2">
          <SelectLimpo
            id={`add-${secao.kind}-${mes}`}
            aria-label={`Adicionar categoria em ${secao.titulo}`}
            value=""
            onChange={(e) => e.target.value && onMudar([...linhas, { chave: ++proximaChave, categoryId: e.target.value, goalId: null, valor: "" }])}
          >
            <option value="">+ Adicionar categoria</option>
            {opcoes.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </SelectLimpo>
        </div>
      )}
      <Total titulo="Total" centavos={soma(linhas)} realizado={servidor.realized} receita={secao.receita} />
    </section>
  );
}

// Um mês do planejamento: linhas editáveis, automáticas e a folga
function CartaoMes({ m, estadoMes, objetivos, categorias, reserveGoalId, editavel, onMudar }) {
  const mudar = (kind, valor) => onMudar({ ...estadoMes, [kind]: valor });
  const objetivosLivres = objetivos.filter((g) => g.id !== reserveGoalId && !estadoMes.GOAL.some((l) => l.goalId === g.id));
  const nomeObjetivo = (id) => objetivos.find((g) => g.id === id)?.name ?? m.goals.lines.find((l) => l.goalId === id)?.name ?? "Objetivo";

  const t = {
    receitas: soma(estadoMes.INCOME),
    fixas: soma(estadoMes.FIXED),
    variaveis: soma(estadoMes.VARIABLE),
    parcelas: centavosDe(paraCampo(m.committed.planned)),
    reserva: centavosDe(estadoMes.RESERVE),
    objetivos: soma(estadoMes.GOAL),
    projetos: centavosDe(paraCampo(m.projects.planned)),
  };
  const folga = folgaEmCentavos(t);
  const real = m.slack.realized;
  const estado = { PAST: "Passado", CURRENT: "Em andamento", FUTURE: "Ainda não começou" }[m.state];

  return (
    <article className={`${cartao} min-w-0 !p-4 sm:!p-5`} aria-labelledby={`titulo-${m.month}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
        <h2 id={`titulo-${m.month}`} className="min-w-0 break-words font-heading text-xl font-bold capitalize text-slate-900">
          {m.label}
        </h2>
        <span className="whitespace-nowrap text-xs font-bold text-slate-500">{estado}</span>
      </div>

      {/* Resumo da folga */}
      <div className={`mt-3 rounded-2xl p-3 ${folga < 0 ? "bg-red-50" : "bg-emerald-50"}`}>
        <p className="text-xs font-bold uppercase tracking-wider text-slate-500">Folga prevista</p>
        <p className={`flex min-w-0 flex-wrap items-center gap-2 whitespace-nowrap text-2xl font-bold ${folga < 0 ? "text-red-700" : "text-emerald-700"}`}>
          {folga < 0 && <FaTriangleExclamation aria-hidden="true" className="text-lg" />}
          {reais(folga)}
        </p>
        {folga < 0 && <p className="text-sm text-red-700">O plano gasta mais do que entra. Reduza despesas, aportes ou adie um projeto.</p>}
        {real != null && (
          <p className="mt-1 text-sm text-slate-600">
            Folga real até agora: <strong className={Number(real) < 0 ? "text-red-700" : "text-slate-900"}>{formatarReais(real)}</strong>
          </p>
        )}
      </div>

      {SECOES.map((s) => (
        <SecaoCategorias key={s.kind} secao={s} mes={m.label} linhas={estadoMes[s.kind]} servidor={m[s.chaveApi]} categorias={categorias} editavel={editavel} onMudar={(v) => mudar(s.kind, v)} />
      ))}

      {/* Parcelas já comprometidas (automático) */}
      <section className="mt-5" aria-label={`Parcelas já comprometidas de ${m.label}`}>
        <h3 className="flex items-center gap-2 font-heading font-bold text-slate-900">
          Parcelas já comprometidas <FaLock aria-hidden="true" className="text-xs text-slate-400" />
        </h3>
        <p className="text-xs text-slate-500">Automático: parcelas de cartão desta fatura e despesas avulsas agendadas.</p>
        <dl className="mt-2 space-y-1 text-sm">
          <div className="flex justify-between gap-2">
            <dt className="min-w-0 text-slate-600">Parcelas de cartão</dt>
            <dd className="shrink-0 whitespace-nowrap">{formatarReais(m.committed.installments)}</dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt className="min-w-0 text-slate-600">Despesas agendadas</dt>
            <dd className="shrink-0 whitespace-nowrap">{formatarReais(m.committed.pending)}</dd>
          </div>
        </dl>
        <Total titulo="Total" centavos={t.parcelas} realizado={m.committed.realized} />
      </section>

      {/* Reserva de emergência (obrigatória) */}
      <section className="mt-5" aria-label={`Reserva de emergência de ${m.label}`}>
        <h3 className="font-heading font-bold text-slate-900">Reserva de emergência</h3>
        <div className="mt-2 flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-slate-800">{m.reserve.goal?.name ?? "Sem objetivo ligado"}</span>
          <CampoValor id={`reserva-${m.month}`} rotulo={`Reserva de emergência em ${m.label}`} valor={estadoMes.RESERVE} editavel={editavel} onMudar={(v) => mudar("RESERVE", v)} />
        </div>
        {m.reserve.goal && (
          <p className="mt-1 text-xs text-slate-500">
            Faltam <strong>{formatarReais(m.reserve.goal.remaining)}</strong> para a meta de {formatarReais(m.reserve.goal.target)}.
          </p>
        )}
        <Barra previsto={paraApi(estadoMes.RESERVE) || 0} realizado={m.reserve.realized} receita rotulo="reserva de emergência" />
      </section>

      {/* Objetivos */}
      <section className="mt-5" aria-label={`Objetivos de ${m.label}`}>
        <h3 className="font-heading font-bold text-slate-900">Objetivos</h3>
        <ul className="mt-2 space-y-3">
          {estadoMes.GOAL.map((l) => {
            const s = m.goals.lines.find((x) => x.goalId === l.goalId);
            const nome = nomeObjetivo(l.goalId);
            return (
              <li key={l.chave}>
                <div className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-slate-800">{nome}</span>
                  <CampoValor id={`g-${l.chave}`} rotulo={`Aporte em ${nome} em ${m.label}`} valor={l.valor} editavel={editavel} onMudar={(v) => mudar("GOAL", estadoMes.GOAL.map((x) => (x.chave === l.chave ? { ...x, valor: v } : x)))} />
                  {editavel && (
                    <button type="button" className={`${botaoIcone} !h-9 !w-9`} aria-label={`Tirar ${nome}`} onClick={() => mudar("GOAL", estadoMes.GOAL.filter((x) => x.chave !== l.chave))}>
                      <FaXmark aria-hidden="true" />
                    </button>
                  )}
                </div>
                {s && <Barra previsto={paraApi(l.valor) || 0} realizado={s.realized} receita rotulo={nome} />}
              </li>
            );
          })}
          {m.goals.lines
            .filter((l) => l.unplanned)
            .map((l) => (
              <li key={`fora-${l.goalId}`} className="flex items-center gap-2 text-sm opacity-80">
                <span className="min-w-0 flex-1 truncate">{l.name}</span>
                <span className="shrink-0 rounded-full bg-amber-50 px-2 py-0.5 text-xs font-bold text-amber-800">fora do plano</span>
                <strong className="shrink-0 whitespace-nowrap">{formatarReais(l.realized)}</strong>
              </li>
            ))}
        </ul>
        {editavel && objetivosLivres.length > 0 && (
          <div className="mt-2 rounded-xl border border-dashed border-slate-300 px-2">
            <SelectLimpo id={`add-goal-${m.month}`} aria-label="Adicionar objetivo" value="" onChange={(e) => e.target.value && mudar("GOAL", [...estadoMes.GOAL, { chave: ++proximaChave, categoryId: null, goalId: e.target.value, valor: "" }])}>
              <option value="">+ Adicionar objetivo</option>
              {objetivosLivres.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </SelectLimpo>
          </div>
        )}
        {(estadoMes.GOAL.length > 0 || m.goals.realized != null) && <Total titulo="Total" centavos={t.objetivos} realizado={m.goals.realized} />}
      </section>

      {/* Projetos de compra (automático) */}
      <section className="mt-5" aria-label={`Projetos de compra de ${m.label}`}>
        <h3 className="flex items-center gap-2 font-heading font-bold text-slate-900">
          Projetos de compra <FaLock aria-hidden="true" className="text-xs text-slate-400" />
        </h3>
        {m.projects.items.length === 0 ? (
          <p className="text-sm text-slate-500">Nenhum projeto sugerido para este mês.</p>
        ) : (
          <ul className="mt-2 space-y-1 text-sm">
            {m.projects.items.map((p) => (
              <li key={`${p.projectId}-${p.installment ?? "v"}`} className="flex justify-between gap-2">
                <span className="min-w-0 truncate text-slate-700">
                  {p.name} <span className="text-slate-500">{p.installment ? `(parcela ${p.installment})` : "(à vista)"}</span>
                </span>
                <span className="shrink-0 whitespace-nowrap">{formatarReais(p.amount)}</span>
              </li>
            ))}
          </ul>
        )}
        <Link to="/app/projetos-de-compra" className="mt-1 inline-block text-sm font-bold text-primary underline">
          Ver projetos de compra
        </Link>
      </section>
    </article>
  );
}

// Editor do planejamento: meses lado a lado no computador e em abas no celular
function PlanejamentoDetalhes() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { erroMe, podeEditar } = useMe();
  const [dados, setDados] = useState(null);
  const [estado, setEstado] = useState(null);
  const [alterado, setAlterado] = useState(false);
  const [categorias, setCategorias] = useState([]);
  const [objetivos, setObjetivos] = useState([]);
  const [erro, setErro] = useState("");
  const [aviso, setAviso] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const [aba, setAba] = useState(null);

  const aplicar = useCallback((d) => {
    setDados(d);
    setEstado((anterior) => manterOrdem(anterior, doServidor(d)));
    setAlterado(false);
    setAba((a) => a ?? (d.months.find((m) => m.state === "CURRENT") ?? d.months[0]).month);
  }, []);

  useEffect(() => {
    let ativo = true;
    Promise.all([api(`/period-plans/${id}`), api("/categories"), api("/goals?status=ACTIVE")])
      .then(([d, c, g]) => {
        if (!ativo) return;
        aplicar(d);
        setCategorias(c);
        setObjetivos(g.goals);
      })
      .catch((e) => ativo && setErro(e.message));
    return () => {
      ativo = false;
    };
  }, [id, aplicar]);

  const editavel = podeEditar && dados?.status !== "CLOSED";
  const mudarMes = (mes, valor) => {
    setEstado((e) => ({ ...e, meses: { ...e.meses, [mes]: valor } }));
    setAlterado(true);
  };

  async function acao(fn, msg) {
    setOcupado(true);
    setErro("");
    setAviso("");
    try {
      const d = await fn();
      if (d) aplicar(d);
      if (msg) setAviso(msg);
    } catch (e) {
      setErro(e.detalhes?.lines?.[0] ?? e.message);
    } finally {
      setOcupado(false);
    }
  }

  const salvar = () => api(`/period-plans/${id}`, enviarJson("PUT", { reserveGoalId: estado.reserveGoalId || null, lines: paraLinhas(estado) }));
  const gerar = () => {
    if (alterado && !window.confirm("Gerar a sugestão de novo substitui os valores que você digitou. Continuar?")) return;
    acao(() => api(`/period-plans/${id}/suggest`, { method: "POST" }), "Sugestão gerada com a média dos últimos 3 meses.");
  };
  const ativar = () =>
    acao(async () => {
      if (alterado) await salvar();
      return api(`/period-plans/${id}/activate`, { method: "POST" });
    }, "Planejamento ativo. Os Projetos de compra passam a usar a folga planejada destes meses.");
  const encerrar = () => {
    if (!window.confirm("Encerrar o planejamento? Ele fica só para consulta.")) return;
    acao(() => api(`/period-plans/${id}/close`, { method: "POST" }), "Planejamento encerrado.");
  };
  const excluir = async () => {
    if (!window.confirm("Excluir este planejamento? Não dá para desfazer.")) return;
    setOcupado(true);
    try {
      await api(`/period-plans/${id}`, { method: "DELETE" });
      navigate("/app/planejamento");
    } catch (e) {
      setErro(e.message);
      setOcupado(false);
    }
  };

  const meses = dados?.months ?? [];
  const opcoesAbas = meses.map((m) => ({ valor: m.month, texto: m.label.split("/")[0] }));
  const reservaOpcoes = objetivos.filter((g) => !Object.values(estado?.meses ?? {}).some((m) => m.GOAL.some((l) => l.goalId === g.id)));

  return (
    <AppLayout semBotaoNovo>
      <Alerta>{erroMe || erro}</Alerta>
      <Alerta tipo="sucesso">{aviso}</Alerta>

      <div className="flex items-center gap-1">
        <Link to="/app/planejamento" className={botaoIcone} aria-label="Voltar para Planejamento">
          <FaArrowLeft aria-hidden="true" />
        </Link>
        <h1 className="min-w-0 flex-1 font-heading text-2xl font-bold capitalize text-slate-900 md:text-3xl">{dados ? dados.label : "Planejamento"}</h1>
        <BotaoAjuda artigo="planejamento" assunto="planejamento do mês e do trimestre" />
      </div>

      {!dados && !erro && (
        <p role="status" className="mt-6 text-slate-500">
          Carregando planejamento...
        </p>
      )}

      {dados && estado && (
        <>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <SeloPlanejamento status={dados.status} />
            <span className="text-sm text-slate-500">{dados.period === "QUARTERLY" ? "Trimestral" : "Mensal"}</span>
          </div>

          {editavel && (
            <div className="mt-4 flex flex-wrap gap-2">
              {alterado && (
                <button type="button" disabled={ocupado} onClick={() => acao(salvar, "Alterações salvas.")} className="inline-flex min-h-11 items-center gap-2 rounded-full bg-primary px-5 font-bold text-white hover:bg-primary-dark disabled:opacity-60">
                  <FaFloppyDisk aria-hidden="true" /> Salvar alterações
                </button>
              )}
              {dados.status === "DRAFT" && (
                <>
                  <button type="button" disabled={ocupado} onClick={gerar} className={botaoSecundario}>
                    <FaWandMagicSparkles aria-hidden="true" /> Gerar sugestão
                  </button>
                  <button type="button" disabled={ocupado} onClick={ativar} className={botaoSecundario}>
                    <FaCirclePlay aria-hidden="true" /> Ativar
                  </button>
                </>
              )}
              {dados.status === "ACTIVE" && (
                <button type="button" disabled={ocupado} onClick={encerrar} className={botaoSecundario}>
                  <FaCircleStop aria-hidden="true" /> Encerrar
                </button>
              )}
              <button type="button" disabled={ocupado} onClick={excluir} className="inline-flex min-h-11 items-center gap-2 rounded-full px-4 font-bold text-red-700 hover:bg-red-50 disabled:opacity-60">
                <FaTrashCan aria-hidden="true" /> Excluir
              </button>
            </div>
          )}

          <div className="mt-4 max-w-md">
            <label htmlFor="objetivo-reserva" className="block text-sm font-medium text-slate-700">
              Objetivo da reserva de emergência
            </label>
            <div className="mt-1 rounded-2xl border border-slate-200 bg-white px-3">
              <SelectLimpo
                id="objetivo-reserva"
                disabled={!editavel}
                value={estado.reserveGoalId}
                onChange={(e) => {
                  setEstado((s) => ({ ...s, reserveGoalId: e.target.value }));
                  setAlterado(true);
                }}
              >
                <option value="">Nenhum (só o valor)</option>
                {reservaOpcoes.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
                {dados.reserveGoalId && !reservaOpcoes.some((g) => g.id === dados.reserveGoalId) && <option value={dados.reserveGoalId}>{meses[0]?.reserve.goal?.name ?? "Objetivo"}</option>}
              </SelectLimpo>
            </div>
          </div>

          {meses.length > 1 && (
            <Alternador legenda="Mês" nome="aba-mes" esconderLegenda opcoes={opcoesAbas} valor={aba} onMudar={setAba} className="mt-4 min-w-0 max-w-md capitalize lg:hidden" />
          )}

          <div className={`mt-4 grid grid-cols-1 items-start gap-4 ${meses.length > 1 ? "lg:grid-cols-3" : "max-w-2xl"}`}>
            {meses.map((m) => (
              <div key={m.month} className={`min-w-0 ${m.month === aba ? "" : "hidden lg:block"}`}>
                <CartaoMes m={m} estadoMes={estado.meses[m.month]} objetivos={objetivos} categorias={categorias} reserveGoalId={estado.reserveGoalId} editavel={editavel} onMudar={(v) => mudarMes(m.month, v)} />
              </div>
            ))}
          </div>

          {editavel && alterado && (
            <div className="sticky bottom-4 z-40 mt-4 flex justify-center">
              <button type="button" disabled={ocupado} onClick={() => acao(salvar, "Alterações salvas.")} className="inline-flex min-h-11 items-center gap-2 rounded-full bg-primary px-6 font-bold text-white shadow-lg hover:bg-primary-dark disabled:opacity-60">
                <FaFloppyDisk aria-hidden="true" /> {ocupado ? "Salvando..." : "Salvar alterações"}
              </button>
            </div>
          )}
        </>
      )}
    </AppLayout>
  );
}

export default PlanejamentoDetalhes;
