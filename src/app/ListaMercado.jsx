import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { FaArrowLeft, FaCamera, FaKeyboard, FaTrashCan, FaMinus, FaPlus, FaPenToSquare, FaCircleCheck, FaRegCircle, FaTriangleExclamation, FaFlagCheckered } from "react-icons/fa6";
import AppLayout from "./AppLayout.jsx";
import BotaoAjuda from "./componentes/BotaoAjuda.jsx";
import BotaoApagar from "./componentes/BotaoApagar.jsx";
import BarraMeta from "./componentes/BarraMeta.jsx";
import Modal from "./componentes/Modal.jsx";
import Interruptor from "./componentes/Interruptor.jsx";
import { QuemLancou } from "./componentes/Avatar.jsx";
import { cartao, botaoIcone, botaoSecundario } from "./componentes/estilos.js";
import { SelectLimpo } from "./componentes/LinhasForm.jsx";
import { useMe } from "./useMe.js";
import Alerta from "../auth/Alerta.jsx";
import { api, enviarJson, formatarReais } from "../lib/api.js";
import { mascarar, paraApi, paraCampo } from "../lib/dinheiro.js";
import { comSubcategorias } from "../lib/categorias.js";
import { hoje } from "../lib/datas.js";
import { reduzirParaLeitura } from "../lib/otimizarImagem.js";

// Com a tela aberta, busca a lista a cada 5 s: o que a família adiciona aparece nos outros celulares
const INTERVALO_SYNC = 5000;

const campoCaixa = "mt-1 w-full rounded-2xl border border-slate-200 px-3 py-2.5 text-lg text-slate-900 focus:outline-none focus-visible:ring-4 focus-visible:ring-primary/20";
const botaoPrimario = "inline-flex min-h-11 items-center justify-center gap-2 rounded-full bg-primary px-5 font-bold text-white hover:bg-primary-dark focus:outline-none focus-visible:ring-4 focus-visible:ring-primary/30 disabled:opacity-60";

// "1.250" (API) → "1,25" (campo) e volta
const qtdParaCampo = (q) => String(Number(q)).replace(".", ",");
const qtdParaApi = (c) => String(c).trim().replace(",", ".");
const porPeso = (u) => /^k?g$/i.test(String(u ?? "").trim());
const qtdValida = (c) => /^\d{1,4}([.,]\d{1,3})?$/.test(String(c).trim()) && Number(qtdParaApi(c)) > 0;

// Envia a foto (já reduzida) para a IA ler. Nada é guardado no servidor.
async function lerFoto(arquivo) {
  const foto = await reduzirParaLeitura(arquivo);
  const r = await fetch("/api/grocery-lists/read-photo", {
    method: "POST",
    credentials: "include",
    cache: "no-store",
    headers: { "Content-Type": foto.type || "image/jpeg" },
    body: foto,
  });
  const dados = await r.json().catch(() => null);
  if (!r.ok) throw new Error(dados?.error ?? "Não consegui ler a foto.");
  return dados;
}

// Folha de confirmação do item: nome, preço e quantidade (+/-; aceita decimais para kg).
// "anterior": atualizando um item pela foto → mostra antes × agora.
function FolhaItem({ titulo, inicial, anterior, aviso, salvando, erro, onSalvar, onFechar, extra }) {
  const [nome, setNome] = useState(inicial.name ?? "");
  const [preco, setPreco] = useState(paraCampo(inicial.price));
  const [qtd, setQtd] = useState(inicial.quantity ? qtdParaCampo(inicial.quantity) : "1");
  const [unidade, setUnidade] = useState(inicial.unit ?? "");
  const [erroLocal, setErroLocal] = useState("");

  // +/- de 1 em 1 (o mínimo pelo botão é o que já está, se for menos de 1: ex. 0,350 kg)
  const somar = (d) => {
    const n = Number(qtdParaApi(qtd)) || 0;
    const novo = d > 0 ? n + 1 : n > 1 ? n - 1 : n;
    setQtd(qtdParaCampo(Math.round(novo * 1000) / 1000));
  };
  const totalPrevisto = (Number(paraApi(preco)) || 0) * (Number(qtdParaApi(qtd)) || 0);
  const mudouPreco = anterior && paraApi(preco) && Number(paraApi(preco)) !== Number(anterior.price);
  const mudouNome = anterior && nome.trim() && nome.trim() !== anterior.name;

  function enviar(e) {
    e.preventDefault();
    if (!nome.trim()) return setErroLocal("Escreva o nome do item.");
    if (!paraApi(preco) || Number(paraApi(preco)) <= 0) return setErroLocal("Digite o preço.");
    if (!qtdValida(qtd)) return setErroLocal("Use uma quantidade maior que zero (ex.: 2 ou 1,250).");
    setErroLocal("");
    onSalvar({ name: nome.trim(), price: paraApi(preco), quantity: qtdParaApi(qtd), unit: unidade.trim() || null });
  }

  return (
    <Modal titulo={titulo} onFechar={onFechar}>
      <form onSubmit={enviar} noValidate className="space-y-4">
        <Alerta>{erro || erroLocal}</Alerta>
        {aviso && <Alerta tipo="info">{aviso}</Alerta>}
        {anterior && (mudouPreco || mudouNome) && (
          <div role="status" className="rounded-2xl bg-amber-50 p-3 text-sm text-amber-900">
            <p className="font-bold">A foto mostrou outro {mudouPreco ? "preço" : "nome"}:</p>
            {mudouNome && (
              <p className="mt-1">
                Nome: <s>{anterior.name}</s> → <strong>{nome.trim()}</strong>
              </p>
            )}
            {mudouPreco && (
              <p className="mt-1">
                Preço: <s>{formatarReais(anterior.price)}</s> → <strong>{formatarReais(paraApi(preco))}</strong>
              </p>
            )}
            <p className="mt-1">Confira e toque em “Atualizar” para ficar com o novo.</p>
          </div>
        )}
        {anterior && !mudouPreco && !mudouNome && <Alerta tipo="sucesso">O preço continua o mesmo.</Alerta>}
        <div>
          <label htmlFor="item-nome" className="block font-medium text-slate-800">
            Item
          </label>
          <input id="item-nome" value={nome} onChange={(e) => setNome(e.target.value)} maxLength={80} placeholder="Ex.: Arroz 5 kg" className={campoCaixa} />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="item-preco" className="block font-medium text-slate-800">
              Preço
            </label>
            <input id="item-preco" inputMode="numeric" value={preco} onChange={(e) => setPreco(mascarar(e.target.value))} placeholder="0,00" className={campoCaixa} />
          </div>
          <div>
            <label htmlFor="item-unidade" className="block font-medium text-slate-800">
              Unidade <span className="text-sm font-normal text-slate-500">(opcional)</span>
            </label>
            <input id="item-unidade" value={unidade} onChange={(e) => setUnidade(e.target.value)} maxLength={20} placeholder="kg, un, 1 L" className={campoCaixa} />
          </div>
        </div>
        <div>
          <label htmlFor="item-qtd" className="block font-medium text-slate-800">
            Quantidade
          </label>
          <div className="mt-1 flex items-center gap-2">
            <button type="button" onClick={() => somar(-1)} className={`${botaoIcone} border border-slate-200`} aria-label="Diminuir a quantidade">
              <FaMinus aria-hidden="true" />
            </button>
            <input id="item-qtd" inputMode="decimal" value={qtd} onChange={(e) => setQtd(e.target.value.replace(/[^\d.,]/g, ""))} className={`${campoCaixa} !mt-0 text-center`} />
            <button type="button" onClick={() => somar(1)} className={`${botaoIcone} border border-slate-200`} aria-label="Aumentar a quantidade">
              <FaPlus aria-hidden="true" />
            </button>
          </div>
          <p className="mt-1 text-sm text-slate-500">Para produto pesado, digite o peso em kg (ex.: 1,250).</p>
        </div>
        <p className="text-right text-slate-700">
          Total do item: <strong className="text-slate-900">{formatarReais(totalPrevisto)}</strong>
        </p>
        <div className="flex flex-wrap justify-end gap-2">
          {extra}
          <button type="submit" disabled={salvando} className={botaoPrimario}>
            {salvando ? "Salvando..." : anterior ? "Atualizar" : inicial.id ? "Salvar" : "Adicionar"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

// Nome e meta de gastos da compra
function FolhaEditarLista({ lista, onFechar, onSalvo }) {
  const [nome, setNome] = useState(lista.name);
  const [meta, setMeta] = useState(paraCampo(lista.budget));
  const [erro, setErro] = useState("");
  const [salvando, setSalvando] = useState(false);

  async function salvar(e) {
    e.preventDefault();
    if (!nome.trim()) return setErro("Dê um nome para a compra.");
    setSalvando(true);
    try {
      const nova = await api(`/grocery-lists/${lista.id}`, enviarJson("PATCH", { name: nome.trim(), budget: paraApi(meta) && Number(paraApi(meta)) > 0 ? paraApi(meta) : null }));
      onSalvo(nova);
    } catch (falha) {
      setErro(falha.message);
      setSalvando(false);
    }
  }

  return (
    <Modal titulo="Nome e meta" onFechar={onFechar}>
      <form onSubmit={salvar} noValidate className="space-y-4">
        <Alerta>{erro}</Alerta>
        <div>
          <label htmlFor="lista-nome" className="block font-medium text-slate-800">
            Nome da compra
          </label>
          <input id="lista-nome" value={nome} onChange={(e) => setNome(e.target.value)} maxLength={60} className={campoCaixa} />
        </div>
        <div>
          <label htmlFor="lista-meta" className="block font-medium text-slate-800">
            Meta de gastos <span className="text-sm font-normal text-slate-500">(opcional)</span>
          </label>
          <input id="lista-meta" inputMode="numeric" value={meta} onChange={(e) => setMeta(mascarar(e.target.value))} placeholder="Sem meta" className={campoCaixa} />
          <p className="mt-1 text-sm text-slate-500">Todos da lista recebem um aviso quando o total chega a 80% e a 100% da meta. Deixe vazio para não usar meta.</p>
        </div>
        <div className="flex justify-end">
          <button type="submit" disabled={salvando} className={botaoPrimario}>
            {salvando ? "Salvando..." : "Salvar"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

// Finalizar: fecha a lista e (opcional) lança uma despesa com o total
function FolhaFinalizar({ lista, onFechar, onFinalizado }) {
  const [lancar, setLancar] = useState(true);
  const [contas, setContas] = useState(null);
  const [categorias, setCategorias] = useState([]);
  const [conta, setConta] = useState("");
  const [categoria, setCategoria] = useState("");
  const [data, setData] = useState(hoje());
  const [descricao, setDescricao] = useState(lista.name);
  const [erro, setErro] = useState("");
  const [salvando, setSalvando] = useState(false);

  useEffect(() => {
    let ativo = true;
    Promise.all([api("/accounts"), api("/categories")])
      .then(([cs, cats]) => {
        if (!ativo) return;
        const abertas = cs.filter((c) => !c.archivedAt);
        setContas(abertas);
        setConta((abertas.find((c) => c.isDefault) ?? abertas[0])?.id ?? "");
        const despesa = comSubcategorias(cats, "EXPENSE");
        setCategorias(despesa);
        setCategoria(despesa.find((c) => c.name === "Mercado")?.id ?? "");
      })
      .catch((e) => ativo && setErro(e.message));
    return () => {
      ativo = false;
    };
  }, []);

  async function finalizar(e) {
    e.preventDefault();
    if (lancar && !conta) return setErro("Escolha a conta ou o cartão.");
    setSalvando(true);
    setErro("");
    try {
      const corpo = lancar ? { expense: { accountId: conta, categoryId: categoria || null, date: data, description: descricao.trim() || undefined } } : {};
      onFinalizado(await api(`/grocery-lists/${lista.id}/finish`, enviarJson("POST", corpo)));
    } catch (falha) {
      setErro(falha.message);
      setSalvando(false);
    }
  }

  const vazia = Number(lista.total) <= 0;
  return (
    <Modal titulo="Finalizar compra" onFechar={onFechar}>
      <form onSubmit={finalizar} noValidate className="space-y-4">
        <Alerta>{erro}</Alerta>
        <p className="text-slate-700">
          Total: <strong className="text-slate-900">{formatarReais(lista.total)}</strong>. A lista sai de “Em andamento” e fica nas finalizadas.
        </p>
        <Interruptor texto="Lançar como despesa" descricao="Cria uma despesa com o total, como no “+ Despesa”." ligado={lancar && !vazia} desabilitado={vazia} onMudar={setLancar} />
        {lancar && !vazia && (
          <>
            <div>
              <label htmlFor="fim-conta" className="block font-medium text-slate-800">
                Pago com
              </label>
              <div className="mt-1 rounded-2xl border border-slate-200 px-3">
                <SelectLimpo id="fim-conta" value={conta} onChange={(e) => setConta(e.target.value)}>
                  {contas === null && <option value="">Carregando...</option>}
                  {contas?.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.type === "CREDIT_CARD" ? `Cartão ${c.name}` : c.name}
                    </option>
                  ))}
                </SelectLimpo>
              </div>
            </div>
            <div>
              <label htmlFor="fim-categoria" className="block font-medium text-slate-800">
                Categoria
              </label>
              <div className="mt-1 rounded-2xl border border-slate-200 px-3">
                <SelectLimpo id="fim-categoria" value={categoria} onChange={(e) => setCategoria(e.target.value)}>
                  <option value="">Sem categoria</option>
                  {categorias.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.rotulo}
                    </option>
                  ))}
                </SelectLimpo>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="fim-data" className="block font-medium text-slate-800">
                  Data
                </label>
                <input id="fim-data" type="date" value={data} onChange={(e) => setData(e.target.value)} className={campoCaixa} />
              </div>
              <div>
                <label htmlFor="fim-descricao" className="block font-medium text-slate-800">
                  Descrição
                </label>
                <input id="fim-descricao" value={descricao} onChange={(e) => setDescricao(e.target.value)} maxLength={120} className={campoCaixa} />
              </div>
            </div>
          </>
        )}
        <div className="flex justify-end">
          <button type="submit" disabled={salvando} className={botaoPrimario}>
            <FaFlagCheckered aria-hidden="true" />
            {salvando ? "Finalizando..." : "Finalizar"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

const AVISOS = {
  perto: "Atenção: o total chegou a 80% da meta.",
  estourou: "O total chegou à meta de gastos (ou passou dela).",
};

// Tela de uma compra de mercado: itens, total fixo embaixo, foto da etiqueta, meta e finalizar
function ListaMercado() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { erroMe, podeEditar } = useMe();
  const [lista, setLista] = useState(null);
  const [erro, setErro] = useState("");
  const [folha, setFolha] = useState(null); // { tipo: "novo" | "item" | "foto-item" | "editar" | "finalizar", ... }
  const [lendo, setLendo] = useState(false);
  const [salvando, setSalvando] = useState(false);
  const [erroFolha, setErroFolha] = useState("");
  const [desfazer, setDesfazer] = useState(null); // item apagado (para "Desfazer")
  const [aviso, setAviso] = useState(""); // aviso da meta (80% / 100%)
  const camera = useRef(null);
  const paraQuem = useRef(null); // item que está sendo atualizado pela foto (null = item novo)
  const nivelAnterior = useRef(undefined);
  const timerDesfazer = useRef(null);

  // Lista nova do servidor; avisa quando a meta sobe de nível (vale para quem só recebeu pelo polling)
  const receber = useCallback((nova) => {
    const antes = nivelAnterior.current;
    if (nova.level === "perto" || nova.level === "estourou") {
      if (nova.level !== antes) setAviso(AVISOS[nova.level]);
    } else setAviso("");
    nivelAnterior.current = nova.level;
    // Resposta atrasada do polling não desfaz o que acabou de ser salvo
    setLista((atual) => (atual && atual.id === nova.id && new Date(nova.updatedAt) < new Date(atual.updatedAt) ? atual : nova));
  }, []);

  const carregar = useCallback(
    () =>
      api(`/grocery-lists/${id}`)
        .then(receber)
        .catch((e) => setErro(e.message)),
    [id, receber],
  );

  useEffect(() => {
    carregar();
  }, [carregar]);

  // Sincronização: a cada 5 s com a tela visível e a compra em andamento
  const ativa = lista?.status === "ACTIVE";
  useEffect(() => {
    if (!ativa) return undefined;
    const t = setInterval(() => {
      if (document.visibilityState === "visible") carregar();
    }, INTERVALO_SYNC);
    const aoVoltar = () => document.visibilityState === "visible" && carregar();
    document.addEventListener("visibilitychange", aoVoltar);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", aoVoltar);
    };
  }, [ativa, carregar]);

  useEffect(() => () => clearTimeout(timerDesfazer.current), []);

  const fecharFolha = () => {
    setFolha(null);
    setErroFolha("");
    setSalvando(false);
  };

  // Abre a câmera (no celular, capture=environment abre direto a traseira)
  function tirarFoto(item = null) {
    paraQuem.current = item;
    setErro("");
    camera.current.value = "";
    camera.current.click();
  }

  async function aoEscolherFoto(e) {
    const arquivo = e.target.files?.[0];
    e.target.value = ""; // a foto não fica guardada em lugar nenhum
    if (!arquivo) return;
    const item = paraQuem.current;
    setLendo(true);
    try {
      const lido = await lerFoto(arquivo);
      const algo = lido.name || lido.price;
      if (item) {
        setFolha({
          tipo: "foto-item",
          item,
          inicial: { ...item, name: lido.name || item.name, price: lido.price || item.price, unit: lido.unit || item.unit },
          aviso: algo ? (lido.price ? "" : "Não deu para ler o preço: confira e digite.") : "Não consegui ler a foto. Confira e digite o que mudou.",
        });
      } else {
        setFolha({
          tipo: "novo",
          inicial: { name: lido.name ?? "", price: lido.price ?? "", unit: lido.unit ?? "" },
          aviso: !algo ? "Não consegui ler a etiqueta. Digite o nome e o preço." : !lido.price ? "Não deu para ler o preço: digite." : !lido.name ? "Não deu para ler o nome: digite." : "",
        });
      }
    } catch (falha) {
      // Falhou a leitura (ou acabou a cota de IA): segue com a digitação
      if (item) setFolha({ tipo: "item", item, aviso: falha.message });
      else setFolha({ tipo: "novo", inicial: {}, aviso: falha.message });
    } finally {
      setLendo(false);
    }
  }

  async function salvar(fn) {
    setSalvando(true);
    setErroFolha("");
    try {
      receber(await fn());
      fecharFolha();
    } catch (falha) {
      setErroFolha(falha.message);
      setSalvando(false);
    }
  }

  const adicionar = (dados) => salvar(() => api(`/grocery-lists/${id}/items`, enviarJson("POST", dados)));
  const atualizar = (item, dados) => salvar(() => api(`/grocery-lists/${id}/items/${item.id}`, enviarJson("PATCH", dados)));

  async function apagar(item) {
    // Some na hora (o total já atualiza); o "Desfazer" recria o item
    setLista((l) => ({ ...l, items: l.items.filter((i) => i.id !== item.id) }));
    fecharFolha();
    try {
      receber(await api(`/grocery-lists/${id}/items/${item.id}`, { method: "DELETE" }));
      setDesfazer(item);
      clearTimeout(timerDesfazer.current);
      timerDesfazer.current = setTimeout(() => setDesfazer(null), 6000);
    } catch (falha) {
      setErro(falha.message);
      carregar();
    }
  }

  async function voltarItem() {
    const item = desfazer;
    setDesfazer(null);
    clearTimeout(timerDesfazer.current);
    try {
      receber(await api(`/grocery-lists/${id}/items`, enviarJson("POST", { name: item.name, price: item.price, quantity: item.quantity, unit: item.unit })));
    } catch (falha) {
      setErro(falha.message);
    }
  }

  async function marcar(item) {
    setLista((l) => ({ ...l, items: l.items.map((i) => (i.id === item.id ? { ...i, checked: !i.checked } : i)) }));
    try {
      receber(await api(`/grocery-lists/${id}/items/${item.id}`, enviarJson("PATCH", { checked: !item.checked })));
    } catch (falha) {
      setErro(falha.message);
      carregar();
    }
  }

  async function excluirLista() {
    try {
      await api(`/grocery-lists/${id}`, { method: "DELETE" });
      navigate("/app/compras-de-mercado", { replace: true });
    } catch (falha) {
      setErro(falha.message);
    }
  }

  const editavel = podeEditar && ativa;

  const barra = lista && (
    <div className="fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-white/95 pb-[env(safe-area-inset-bottom)] shadow-[0_-8px_24px_-12px_rgba(70,79,163,0.25)] backdrop-blur lg:left-72">
      {desfazer && (
        <div role="status" className="mx-auto flex max-w-xl items-center justify-between gap-3 bg-slate-900 px-4 py-2 text-sm text-white">
          <span className="min-w-0 truncate">“{desfazer.name}” removido.</span>
          <button type="button" onClick={voltarItem} className="min-h-11 shrink-0 px-2 font-bold text-amber-300 underline">
            Desfazer
          </button>
        </div>
      )}
      <div className="mx-auto flex max-w-xl items-center gap-3 px-4 py-3">
        <div className="min-w-0 flex-1">
          <p className="text-xs font-bold uppercase tracking-wider text-slate-500">Total</p>
          <p aria-live="polite" className={`font-heading text-2xl font-bold ${lista.level === "estourou" ? "text-red-600" : "text-slate-900"}`}>
            {formatarReais(lista.total)}
          </p>
        </div>
        {editavel && (
          <>
            <button type="button" onClick={() => setFolha({ tipo: "novo", inicial: {} })} className={botaoIcone} aria-label="Digitar item sem foto">
              <FaKeyboard aria-hidden="true" className="text-xl" />
            </button>
            <button type="button" onClick={() => tirarFoto(null)} disabled={lendo} className={botaoPrimario}>
              <FaCamera aria-hidden="true" />
              {lendo ? "Lendo a foto..." : "Adicionar item"}
            </button>
          </>
        )}
      </div>
    </div>
  );

  const itemAberto = folha?.item;

  return (
    <AppLayout semBotaoNovo barraInferior={barra}>
      <Alerta>{erroMe || erro}</Alerta>

      <div className="flex items-center gap-1">
        <Link to={`/app/compras-de-mercado${lista && !ativa ? "?aba=FINISHED" : ""}`} className={botaoIcone} aria-label="Voltar para as compras">
          <FaArrowLeft aria-hidden="true" className="text-lg" />
        </Link>
        <h1 className="min-w-0 flex-1 truncate font-heading text-2xl font-bold text-slate-900 md:text-4xl">{lista?.name ?? "Compra"}</h1>
        <BotaoAjuda artigo="compras-de-mercado" assunto="compras de mercado" />
        {editavel && (
          <button type="button" onClick={() => setFolha({ tipo: "editar" })} className={botaoIcone} aria-label="Nome e meta de gastos">
            <FaPenToSquare aria-hidden="true" className="text-lg" />
          </button>
        )}
      </div>

      {!lista && !erro && (
        <p role="status" className="mt-6 text-slate-500">
          Carregando...
        </p>
      )}

      {lista && (
        <>
          {!ativa && (
            <Alerta tipo="info" className="mt-4">
              Compra finalizada em {new Date(lista.finishedAt).toLocaleDateString("pt-BR")}
              {lista.transactionId ? ". A despesa foi lançada." : "."}
            </Alerta>
          )}
          {aviso && ativa && (
            <div role="alert" className={`mt-4 flex items-start gap-2 rounded-2xl p-3 text-sm font-medium ${lista.level === "estourou" ? "bg-red-50 text-red-800" : "bg-amber-50 text-amber-900"}`}>
              <FaTriangleExclamation aria-hidden="true" className="mt-0.5 shrink-0" />
              <span className="flex-1">{aviso}</span>
              <button type="button" onClick={() => setAviso("")} className="shrink-0 font-bold underline">
                OK
              </button>
            </div>
          )}

          {lista.budget ? (
            <BarraMeta lista={lista} />
          ) : (
            editavel && (
              <button type="button" onClick={() => setFolha({ tipo: "editar" })} className="mt-3 text-sm font-bold text-primary underline">
                Definir meta de gastos
              </button>
            )
          )}

          {lista.items.length === 0 ? (
            <section className={`${cartao} mt-5 text-center`}>
              <FaCamera aria-hidden="true" className="mx-auto text-4xl text-primary" />
              <p className="mx-auto mt-3 max-w-md text-slate-600">
                {editavel ? "Toque em “Adicionar item” e fotografe a etiqueta de preço da prateleira (ou o produto). O app lê o nome e o preço para você conferir." : "Nenhum item nesta compra."}
              </p>
            </section>
          ) : (
            <ul aria-label="Itens da compra" className={`${cartao} mt-5 divide-y divide-slate-100 !p-2 sm:!p-4`}>
              {lista.items.map((i) => (
                <li key={i.id} className="flex items-center gap-1 py-1">
                  {editavel && (
                    <button type="button" onClick={() => marcar(i)} className={botaoIcone} aria-label={i.checked ? `Desmarcar ${i.name}` : `Marcar ${i.name} como pego`} aria-pressed={i.checked}>
                      {i.checked ? <FaCircleCheck aria-hidden="true" className="text-xl text-emerald-600" /> : <FaRegCircle aria-hidden="true" className="text-xl text-slate-400" />}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={!editavel}
                    onClick={() => setFolha({ tipo: "item", item: i })}
                    className="min-w-0 flex-1 rounded-xl px-2 py-2 text-left hover:bg-soft disabled:hover:bg-transparent"
                  >
                    <span className={`block break-words font-bold ${i.checked ? "text-slate-400 line-through" : "text-slate-900"}`}>{i.name}</span>
                    <span className="block text-sm text-slate-500">
                      {porPeso(i.unit) ? `${qtdParaCampo(i.quantity)} ${i.unit} × ` : `${qtdParaCampo(i.quantity)} × `}
                      {formatarReais(i.price)}
                      {i.unit && !porPeso(i.unit) && ` · ${i.unit}`}
                      <QuemLancou pessoa={i.createdBy} />
                    </span>
                  </button>
                  <span className="shrink-0 px-1 font-bold text-slate-900">{formatarReais(i.total)}</span>
                  {editavel && (
                    <button type="button" onClick={() => apagar(i)} className={`${botaoIcone} !text-red-600 hover:!bg-red-50`} aria-label={`Excluir ${i.name}`}>
                      <FaTrashCan aria-hidden="true" />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}

          {editavel && lista.items.length > 0 && (
            <div className="mt-5 flex justify-center">
              <button type="button" onClick={() => setFolha({ tipo: "finalizar" })} className={botaoSecundario}>
                <FaFlagCheckered aria-hidden="true" /> Finalizar compra
              </button>
            </div>
          )}

          {podeEditar && (
            <div className="mt-8 flex justify-center">
              <BotaoApagar texto="Excluir esta compra" pergunta="Excluir esta compra e todos os itens? Uma despesa já lançada continua nos lançamentos." onConfirmar={excluirLista} />
            </div>
          )}
        </>
      )}

      {/* Câmera: a foto é lida na memória, enviada reduzida e descartada */}
      <input ref={camera} type="file" accept="image/*" capture="environment" onChange={aoEscolherFoto} className="hidden" aria-hidden="true" tabIndex={-1} />

      {folha?.tipo === "novo" && (
        <FolhaItem titulo="Adicionar item" inicial={folha.inicial} aviso={folha.aviso} salvando={salvando} erro={erroFolha} onSalvar={adicionar} onFechar={fecharFolha} />
      )}
      {folha?.tipo === "item" && (
        <FolhaItem
          key={itemAberto.id}
          titulo="Item"
          inicial={itemAberto}
          aviso={folha.aviso}
          salvando={salvando}
          erro={erroFolha}
          onSalvar={(d) => atualizar(itemAberto, d)}
          onFechar={fecharFolha}
          extra={
            <>
              <button type="button" onClick={() => apagar(itemAberto)} className="inline-flex min-h-11 items-center gap-2 rounded-full px-4 font-bold text-red-700 hover:bg-red-50">
                <FaTrashCan aria-hidden="true" /> Excluir
              </button>
              <button
                type="button"
                disabled={lendo}
                onClick={() => {
                  fecharFolha();
                  tirarFoto(itemAberto);
                }}
                className={botaoSecundario}
              >
                <FaCamera aria-hidden="true" /> Atualizar pela foto
              </button>
            </>
          }
        />
      )}
      {folha?.tipo === "foto-item" && (
        <FolhaItem
          titulo="Atualizar pela foto"
          inicial={folha.inicial}
          anterior={folha.item}
          aviso={folha.aviso}
          salvando={salvando}
          erro={erroFolha}
          onSalvar={(d) => atualizar(folha.item, d)}
          onFechar={fecharFolha}
        />
      )}
      {folha?.tipo === "editar" && lista && (
        <FolhaEditarLista
          lista={lista}
          onFechar={fecharFolha}
          onSalvo={(nova) => {
            receber(nova);
            fecharFolha();
          }}
        />
      )}
      {folha?.tipo === "finalizar" && lista && (
        <FolhaFinalizar
          lista={lista}
          onFechar={fecharFolha}
          onFinalizado={(nova) => {
            receber(nova);
            fecharFolha();
          }}
        />
      )}
    </AppLayout>
  );
}

export default ListaMercado;
