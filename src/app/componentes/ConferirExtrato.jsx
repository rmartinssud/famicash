import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { FaCamera, FaFilePdf, FaImages, FaXmark, FaLock, FaCircleCheck, FaTriangleExclamation, FaMagnifyingGlassDollar, FaTrashCan, FaClockRotateLeft, FaArrowLeft } from "react-icons/fa6";
import Modal from "./Modal.jsx";
import CampoSelect from "./CampoSelect.jsx";
import Alerta from "../../auth/Alerta.jsx";
import { botaoSecundario } from "./estilos.js";
import { api, enviarJson, formatarReais } from "../../lib/api.js";
import { reduzirParaLeitura } from "../../lib/otimizarImagem.js";
import { comSubcategorias } from "../../lib/categorias.js";
import { nomeDoMes } from "../../lib/datas.js";

// ─────────────────────────────────────────────
// Conferir extrato (planos pagos): a pessoa envia o extrato da conta (ou a fatura do cartão)
// em PDF ou fotos; a IA lê e o servidor compara com os lançamentos do app.
// Nada muda sem a pessoa tocar em Aplicar. O arquivo não é guardado: só o resumo.
// Props: conta (da API), invoiceMonth (só cartão), podeUsarIA (plano pago), onFechar, onMudou (algo aplicado)
// ─────────────────────────────────────────────

const MAX_FOTOS = 8;
const MAX_MB = 20;
const botaoPrimario = "inline-flex min-h-11 items-center justify-center gap-2 rounded-full bg-primary px-5 font-bold text-white hover:bg-primary-dark focus:outline-none focus-visible:ring-4 focus-visible:ring-primary/30 disabled:opacity-60";
const botaoPequeno = "inline-flex min-h-10 items-center justify-center gap-1 rounded-full px-4 text-sm font-bold transition focus:outline-none focus-visible:ring-4 focus-visible:ring-primary/30 disabled:opacity-50";

const paraBase64 = (blob) =>
  new Promise((ok, falha) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result).split(",")[1] ?? "");
    r.onerror = () => falha(new Error("Não foi possível ler o arquivo."));
    r.readAsDataURL(blob);
  });

const dia = (d) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}` : "");
const ehPdf = (a) => a.type === "application/pdf" || /\.pdf$/i.test(a.name ?? "");
const comSinal = (valor, entrada) => `${entrada ? "+" : "−"} ${formatarReais(valor)}`;

const TITULOS = {
  falta: "Está no extrato, falta no app",
  sobra: "Está no app, não aparece no extrato",
  valor: "Valor diferente",
  data: "Data diferente",
  efetivar: "Pendente no app, já aconteceu",
  transferencia: "Transferência ou pagamento de fatura",
  saldo: "Diferença de saldo",
};
const BOTAO = { create: "Criar", fix: "Corrigir", confirm: "Efetivar", pending: "Marcar pendente", delete: "Excluir", adjust: "Ajustar saldo" };
const FEITO = { create: "Criado", fix: "Corrigido", confirm: "Efetivado", pending: "Marcado pendente", delete: "Excluído", adjust: "Ajustado" };

// Envio do arquivo
function Envio({ conta, invoiceMonth, onConferido }) {
  const [arquivos, setArquivos] = useState([]);
  const [erro, setErro] = useState("");
  const [enviando, setEnviando] = useState(false);
  const camera = useRef(null);
  const galeria = useRef(null);
  const temPdf = arquivos.some(ehPdf);

  function adicionar(e) {
    const novos = [...(e.target.files ?? [])];
    e.target.value = "";
    if (!novos.length) return;
    setErro("");
    const pdf = novos.find(ehPdf);
    if (pdf) {
      if (novos.length > 1 || arquivos.length) return setErro("Envie só um PDF, ou só fotos.");
      if (pdf.size > MAX_MB * 1024 * 1024) return setErro(`O PDF pode ter até ${MAX_MB} MB.`);
      return setArquivos([pdf]);
    }
    if (temPdf) return setErro("Envie só um PDF, ou só fotos.");
    const todas = [...arquivos, ...novos];
    if (todas.length > MAX_FOTOS) return setErro(`Até ${MAX_FOTOS} fotos por conferência.`);
    setArquivos(todas);
  }

  async function conferir() {
    setEnviando(true);
    setErro("");
    try {
      const files = [];
      for (const a of arquivos) {
        const blob = ehPdf(a) ? a : await reduzirParaLeitura(a, 2000, 0.85);
        files.push({ mime: ehPdf(a) ? "application/pdf" : blob.type || "image/jpeg", data: await paraBase64(blob) });
      }
      const dados = await api("/statement-checks", { method: "POST", body: JSON.stringify({ accountId: conta.id, invoiceMonth: invoiceMonth ?? null, files }) });
      setArquivos([]); // nada fica guardado
      onConferido(dados);
    } catch (falha) {
      setErro(falha.message);
      setEnviando(false);
    }
  }

  return (
    <div className="space-y-4">
      <Alerta>{erro}</Alerta>
      <p className="text-slate-700">
        {invoiceMonth ? (
          <>
            Envie a fatura de <strong className="first-letter:uppercase">{nomeDoMes(invoiceMonth)}</strong> do {conta.name}: o PDF do banco ou prints/fotos (até {MAX_FOTOS}).
          </>
        ) : (
          <>
            Envie o extrato da conta <strong>{conta.name}</strong>: o PDF do banco ou prints/fotos (até {MAX_FOTOS}).
          </>
        )}
      </p>
      <p className="text-sm text-slate-500">A IA lê os lançamentos e compara com o app. Nada muda sem você tocar em Aplicar. O arquivo não é guardado.</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={enviando || temPdf || arquivos.length >= MAX_FOTOS} onClick={() => camera.current.click()} className={botaoSecundario}>
          <FaCamera aria-hidden="true" /> {arquivos.length ? "Mais uma foto" : "Tirar foto"}
        </button>
        <button type="button" disabled={enviando || temPdf} onClick={() => galeria.current.click()} className={botaoSecundario}>
          <FaImages aria-hidden="true" /> Escolher PDF ou prints
        </button>
      </div>
      {arquivos.length > 0 && (
        <ul aria-label="Arquivos do extrato" className="space-y-1">
          {arquivos.map((a, i) => (
            <li key={`${a.name}-${i}`} className="flex items-center justify-between gap-2 rounded-xl bg-soft px-3 py-2">
              <span className="flex min-w-0 items-center gap-2 truncate">
                {ehPdf(a) ? <FaFilePdf aria-hidden="true" className="text-red-600" /> : <FaImages aria-hidden="true" className="text-primary" />}
                {ehPdf(a) ? a.name || "Extrato em PDF" : `Foto ${i + 1}`}
              </span>
              <button type="button" disabled={enviando} onClick={() => setArquivos((l) => l.filter((_, j) => j !== i))} className="min-h-10 px-2 text-slate-500" aria-label={`Tirar ${ehPdf(a) ? "o PDF" : `a foto ${i + 1}`}`}>
                <FaXmark aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex justify-end">
        <button type="button" disabled={enviando || !arquivos.length} onClick={conferir} className={botaoPrimario}>
          <FaMagnifyingGlassDollar aria-hidden="true" />
          {enviando ? "Conferindo... (pode levar 1 minuto)" : "Conferir"}
        </button>
      </div>
      <input ref={camera} type="file" accept="image/*" capture="environment" onChange={adicionar} className="hidden" aria-hidden="true" tabIndex={-1} />
      <input ref={galeria} type="file" accept="application/pdf,image/*" multiple onChange={adicionar} className="hidden" aria-hidden="true" tabIndex={-1} />
    </div>
  );
}

// Uma sugestão com Aplicar / Ignorar
function Sugestao({ s, categorias, categoria, onCategoria, podeAplicar, ocupado, onAgir }) {
  const aberta = s.status === "aberta";
  const l = s.line;
  const t = s.tx;
  const tipoCat = l?.in && s.kind === "falta" && !categorias.cartao ? "INCOME" : "EXPENSE";
  const opcoes = comSubcategorias(categorias.lista, tipoCat);
  const agir = (action) => onAgir([{ id: s.id, action, ...(action === "create" ? { categoryId: categoria || null } : {}) }]);

  let detalhe;
  if (s.kind === "saldo") {
    const v = Number(s.newAmount);
    detalhe = (
      <p>
        Mesmo com as outras sugestões, o saldo do app fica {formatarReais(Math.abs(v))} {v > 0 ? "abaixo" : "acima"} do extrato. O ajuste cria um “Ajuste de saldo” em {dia(s.newDate)} (não conta como receita nem despesa do mês).
      </p>
    );
  } else if (s.kind === "falta" || s.kind === "transferencia") {
    detalhe = (
      <p>
        <strong>{l.description}</strong> · {dia(l.date)} · <span className={l.in ? "text-emerald-700" : "text-red-700"}>{comSinal(l.amount, l.in)}</span>
        {s.kind === "transferencia" && <span className="block text-sm text-slate-500">Não vira receita nem despesa. Se faltar no app, lance como transferência (ou pagamento de fatura).</span>}
      </p>
    );
  } else {
    detalhe = (
      <p>
        <strong>{t.description}</strong> · {dia(t.date)} · {comSinal(t.amount, t.in)}
        {t.status === "PENDING" && <span className="text-amber-700"> (pendente)</span>}
        {s.newAmount && <span className="block">No extrato: <strong>{formatarReais(s.newAmount)}</strong></span>}
        {s.newDate && s.kind !== "efetivar" && <span className="block">Data no extrato: <strong>{dia(s.newDate)}</strong></span>}
        {s.kind === "sobra" && !s.actions.length && <span className="block text-sm text-slate-500">{t.transfer ? "Pagamento de fatura: confira pela tela do cartão." : "Compra parcelada: confira pela tela da compra."}</span>}
      </p>
    );
  }

  return (
    <li className={`rounded-2xl border p-4 ${aberta ? "border-slate-200 bg-white" : "border-slate-100 bg-slate-50 text-slate-500"}`}>
      <p className="text-sm font-bold uppercase tracking-wide text-slate-500">{TITULOS[s.kind]}</p>
      <div className="mt-1 text-base text-slate-800">{detalhe}</div>
      {aberta && s.kind === "falta" && podeAplicar && (
        <CampoSelect label="Categoria" value={categoria} onChange={(e) => onCategoria(e.target.value)} className="mt-3">
          <option value="">Sem categoria</option>
          {opcoes.map((c) => (
            <option key={c.id} value={c.id}>
              {c.rotulo}
            </option>
          ))}
        </CampoSelect>
      )}
      {!aberta && <p className="mt-2 text-sm font-bold">{s.status === "ignorada" ? "Ignorada" : FEITO[s.applied] ?? "Aplicada"}</p>}
      {aberta && podeAplicar && (
        <div className="mt-3 flex flex-wrap gap-2">
          {s.actions.map((a) => (
            <button key={a} type="button" disabled={ocupado} onClick={() => agir(a)} className={`${botaoPequeno} ${a === "delete" ? "bg-red-50 text-red-700 hover:bg-red-100" : "bg-primary text-white hover:bg-primary-dark"}`}>
              {BOTAO[a]}
            </button>
          ))}
          <button type="button" disabled={ocupado} onClick={() => agir("ignore")} className={`${botaoPequeno} text-slate-600 hover:bg-soft`}>
            Ignorar
          </button>
        </div>
      )}
    </li>
  );
}

// Resultado (resumo guardado) com as sugestões
function Resultado({ c, categorias, onAtualizado, onApagado }) {
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState("");
  const [aviso, setAviso] = useState("");
  // Categoria escolhida em cada "falta no app" (começa na sugerida pela IA)
  const [cats, setCats] = useState({});
  const catDe = (s) => cats[s.id] ?? s.categoryId ?? "";
  const cartao = c.kind === "CARD";
  const abertas = c.suggestions.filter((s) => s.status === "aberta" && s.actions.length);
  const simples = abertas.filter((s) => s.simple);
  const resta = Number(c.totals.remaining ?? 0);
  const ok = !abertas.length && Math.abs(resta) < 0.01;

  async function agir(items) {
    setOcupado(true);
    setErro("");
    setAviso("");
    try {
      const r = await api(`/statement-checks/${c.id}/apply`, enviarJson("POST", { items }));
      if (r.errors.length) setErro(r.errors.map((e) => e.error).join(" "));
      else if (items.length > 1) setAviso(`${items.length} sugestões aplicadas.`);
      onAtualizado(r.check, items.some((i) => i.action !== "ignore"));
    } catch (falha) {
      setErro(falha.message);
    } finally {
      setOcupado(false);
    }
  }

  async function apagar() {
    if (!window.confirm("Apagar esta conferência? Os lançamentos já aplicados continuam no app.")) return;
    try {
      await api(`/statement-checks/${c.id}`, { method: "DELETE" });
      onApagado();
    } catch (falha) {
      setErro(falha.message);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-start gap-2">
        {ok ? <FaCircleCheck aria-hidden="true" className="mt-1 shrink-0 text-xl text-emerald-600" /> : <FaTriangleExclamation aria-hidden="true" className="mt-1 shrink-0 text-xl text-amber-600" />}
        <div className="min-w-0">
          <p className="font-heading text-lg font-bold text-slate-900">{ok ? "Tudo certo com o extrato" : `${abertas.length} ${abertas.length === 1 ? "sugestão" : "sugestões"} para conferir`}</p>
          <p className="text-sm text-slate-600">
            {cartao ? <>Fatura de <span className="first-letter:uppercase">{nomeDoMes(c.invoiceMonth)}</span></> : <>Período {dia(c.periodStart)} a {dia(c.periodEnd)}</>} · {c.linesRead} lançamentos lidos, {c.matched} encontrados no app
            {c.transfersRecognized > 0 && `, ${c.transfersRecognized} pagamento(s) de fatura reconhecido(s)`}
          </p>
        </div>
      </div>

      {c.totals.statement !== null && (
        <dl className="grid grid-cols-2 gap-3 rounded-2xl bg-soft p-4">
          <div>
            <dt className="text-sm text-slate-500">{cartao ? "Total no extrato" : "Saldo no extrato"}</dt>
            <dd className="font-bold text-slate-900">{formatarReais(c.totals.statement)}</dd>
          </div>
          <div>
            <dt className="text-sm text-slate-500">{cartao ? "Total no app" : `Saldo no app em ${dia(c.periodEnd)}`}</dt>
            <dd className="font-bold text-slate-900">{formatarReais(c.totals.app)}</dd>
          </div>
          <div className="col-span-2">
            <dt className="text-sm text-slate-500">Diferença {abertas.length ? "depois das sugestões" : ""}</dt>
            <dd className={`font-bold ${Math.abs(resta) < 0.01 ? "text-emerald-700" : "text-amber-700"}`}>{formatarReais(resta)}</dd>
          </div>
        </dl>
      )}

      <Alerta>{erro}</Alerta>
      <Alerta tipo="sucesso">{aviso}</Alerta>
      {!c.access.canApply && <Alerta tipo="info">Seu acesso é somente leitura: você vê as sugestões, mas não aplica.</Alerta>}

      {c.access.canApply && simples.length > 1 && (
        <button type="button" disabled={ocupado} onClick={() => agir(simples.map((s) => ({ id: s.id, action: s.actions[0], ...(s.kind === "falta" ? { categoryId: catDe(s) || null } : {}) })))} className={`${botaoPrimario} w-full`}>
          Aplicar todas as simples ({simples.length})
        </button>
      )}

      <ul className="space-y-3" aria-label="Sugestões">
        {c.suggestions.map((s) => (
          <Sugestao key={s.id} s={s} categorias={{ ...categorias, cartao }} categoria={catDe(s)} onCategoria={(v) => setCats((m) => ({ ...m, [s.id]: v }))} podeAplicar={c.access.canApply} ocupado={ocupado} onAgir={agir} />
        ))}
      </ul>

      {c.access.canApply && (
        <button type="button" onClick={apagar} className={`${botaoPequeno} text-red-700 hover:bg-red-50`}>
          <FaTrashCan aria-hidden="true" /> Apagar conferência
        </button>
      )}
    </div>
  );
}

export function FolhaConferirExtrato({ conta, invoiceMonth = null, podeUsarIA, onFechar, onMudou }) {
  const [salvas, setSalvas] = useState(null);
  const [atual, setAtual] = useState(null);
  const [novo, setNovo] = useState(false);
  const [categorias, setCategorias] = useState([]);
  const [erro, setErro] = useState("");

  const carregar = useCallback(() => {
    const q = new URLSearchParams({ accountId: conta.id, ...(invoiceMonth ? { invoiceMonth } : {}) });
    api(`/statement-checks?${q}`)
      .then((r) => setSalvas(r.checks))
      .catch((e) => setErro(e.message));
  }, [conta.id, invoiceMonth]);

  useEffect(() => {
    carregar();
    api("/categories").then(setCategorias).catch(() => setCategorias([]));
  }, [carregar]);

  async function abrir(id) {
    setErro("");
    try {
      setAtual(await api(`/statement-checks/${id}`));
    } catch (falha) {
      setErro(falha.message);
    }
  }

  const voltar = () => {
    setAtual(null);
    setNovo(false);
    carregar();
  };
  const titulo = invoiceMonth ? "Conferir fatura" : "Conferir extrato";
  const mostrarEnvio = !atual && (novo || salvas?.length === 0);

  return (
    <Modal titulo={titulo} onFechar={onFechar}>
      <div className="space-y-4">
        <Alerta>{erro}</Alerta>
        {(atual || novo) && salvas?.length > 0 && (
          <button type="button" onClick={voltar} className={`${botaoPequeno} -ml-2 text-primary hover:bg-soft`}>
            <FaArrowLeft aria-hidden="true" /> Conferências
          </button>
        )}

        {atual && (
          <Resultado
            c={atual}
            categorias={{ lista: categorias }}
            onAtualizado={(c, mudou) => {
              setAtual(c);
              if (mudou) onMudou?.();
            }}
            onApagado={voltar}
          />
        )}

        {mostrarEnvio &&
          (podeUsarIA ? (
            <Envio
              conta={conta}
              invoiceMonth={invoiceMonth}
              onConferido={(c) => {
                setNovo(false);
                setAtual(c);
                carregar();
              }}
            />
          ) : (
            <div className="space-y-3 text-slate-700">
              <p className="flex items-center gap-2 font-bold text-slate-900">
                <FaLock aria-hidden="true" /> Disponível nos planos pagos
              </p>
              <p>A IA lê o extrato do banco (ou a fatura do cartão), compara com os seus lançamentos e sugere o que criar, corrigir ou excluir. Está nos planos Família e Família+.</p>
              <div className="flex justify-end">
                <Link to="/app/plano" className={botaoPrimario}>
                  Ver planos
                </Link>
              </div>
            </div>
          ))}

        {!atual && !novo && salvas === null && !erro && <p role="status" className="text-slate-500">Carregando...</p>}
        {!atual && !novo && salvas?.length > 0 && (
          <div className="space-y-3">
            <button type="button" onClick={() => setNovo(true)} className={`${botaoPrimario} w-full`}>
              {podeUsarIA ? <FaMagnifyingGlassDollar aria-hidden="true" /> : <FaLock aria-hidden="true" />} Nova conferência
            </button>
            <h3 className="flex items-center gap-2 pt-2 text-sm font-bold uppercase tracking-wide text-slate-500">
              <FaClockRotateLeft aria-hidden="true" /> Conferências anteriores
            </h3>
            <ul className="divide-y divide-slate-100">
              {salvas.map((s) => (
                <li key={s.id}>
                  <button type="button" onClick={() => abrir(s.id)} className="flex w-full items-center justify-between gap-3 rounded-2xl px-2 py-3 text-left hover:bg-soft focus:outline-none focus-visible:ring-4 focus-visible:ring-primary/30">
                    <span className="min-w-0">
                      <span className="block font-bold text-slate-900">{s.kind === "CARD" ? <span className="first-letter:uppercase">Fatura de {nomeDoMes(s.invoiceMonth)}</span> : `${dia(s.periodStart)} a ${dia(s.periodEnd)}`}</span>
                      <span className="block text-sm text-slate-500">Conferido em {new Date(s.createdAt).toLocaleDateString("pt-BR")}</span>
                    </span>
                    <span className={`shrink-0 text-sm font-bold ${s.openCount ? "text-amber-700" : "text-emerald-700"}`}>{s.openCount ? `${s.openCount} em aberto` : "Concluída"}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Modal>
  );
}

// Botão "Conferir extrato" (com cadeado no Grátis)
export function BotaoConferirExtrato({ podeUsarIA, onClick, children = "Conferir extrato", className = botaoSecundario }) {
  return (
    <button type="button" onClick={onClick} className={className} aria-label={podeUsarIA ? undefined : `${children} (disponível nos planos pagos)`}>
      {podeUsarIA ? <FaMagnifyingGlassDollar aria-hidden="true" /> : <FaLock aria-hidden="true" />}
      {children}
    </button>
  );
}
