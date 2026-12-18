import { useId, useState } from "react";
import { FaBarsStaggered, FaAlignLeft, FaCreditCard, FaListOl, FaTriangleExclamation, FaMoneyBill1, FaPlus, FaTrashCan, FaCircleInfo } from "react-icons/fa6";
import FolhaCheia from "./FolhaCheia.jsx";
import Interruptor from "./Interruptor.jsx";
import { classeCampo, Linha, SelectLimpo } from "./LinhasForm.jsx";
import { botaoIcone } from "./estilos.js";
import Alerta from "../../auth/Alerta.jsx";
import { api, enviarJson, errosPorCampo, formatarReais } from "../../lib/api.js";
import { mascarar, paraApi, paraCampo, centavosDe } from "../../lib/dinheiro.js";

let proximaChave = 0;
const novoItem = (i = {}) => ({ chave: ++proximaChave, nome: i.name ?? "", quantidade: String(i.quantity ?? 1), preco: i.unitPrice ? paraCampo(i.unitPrice) : "" });

// Criar ou editar um projeto de compra (itens com quantidade e preço, ou só um valor estimado)
function FormProjetoCompra({ projeto = null, onFechar, onSalvo }) {
  const base = useId();
  const id = (s) => `${base}-${s}`;
  const formId = id("form");
  const editando = Boolean(projeto);

  const [nome, setNome] = useState(projeto?.name ?? "");
  const [descricao, setDescricao] = useState(projeto?.description ?? "");
  const [urgente, setUrgente] = useState(projeto?.urgent ?? false);
  const [pagamento, setPagamento] = useState(projeto?.payment ?? "CASH");
  const [parcelas, setParcelas] = useState(String(projeto?.installments ?? 2));
  const [estimado, setEstimado] = useState(projeto?.estimatedAmount ? paraCampo(projeto.estimatedAmount) : "");
  const [itens, setItens] = useState(() => (projeto?.items ?? []).map(novoItem));
  const [erros, setErros] = useState({});
  const [erro, setErro] = useState("");
  const [salvando, setSalvando] = useState(false);

  const mudarItem = (chave, campo, valor) => setItens((l) => l.map((i) => (i.chave === chave ? { ...i, [campo]: valor } : i)));
  const totalItens = itens.reduce((s, i) => s + centavosDe(i.preco) * (Number(i.quantidade) || 0), 0) / 100;

  async function salvar(e) {
    e.preventDefault();
    const novos = {};
    if (!nome.trim()) novos.name = "Dê um nome para o projeto.";
    itens.forEach((i, n) => {
      if (!i.nome.trim()) novos[`items.${n}.name`] = "Dê um nome para o item.";
      if (!centavosDe(i.preco)) novos[`items.${n}.unitPrice`] = "Informe o preço.";
      const q = Number(i.quantidade);
      if (!Number.isInteger(q) || q < 1 || q > 999) novos[`items.${n}.quantity`] = "De 1 a 999.";
    });
    if (!itens.length && !centavosDe(estimado)) novos.estimatedAmount = "Adicione itens ou informe um valor estimado.";
    setErros(novos);
    setErro("");
    if (Object.keys(novos).length) return;

    const corpo = {
      name: nome.trim(),
      description: descricao.trim() || null,
      urgent: urgente,
      payment: pagamento,
      installments: pagamento === "INSTALLMENTS" ? Number(parcelas) : 1,
      estimatedAmount: itens.length ? null : paraApi(estimado),
      items: itens.map((i) => ({ name: i.nome.trim(), quantity: Number(i.quantidade), unitPrice: paraApi(i.preco) })),
    };
    setSalvando(true);
    try {
      const salvo = editando ? await api(`/purchase-projects/${projeto.id}`, enviarJson("PUT", corpo)) : await api("/purchase-projects", enviarJson("POST", corpo));
      onSalvo(salvo);
    } catch (falha) {
      setErros(errosPorCampo(falha));
      setErro(falha.message);
      setSalvando(false);
    }
  }

  return (
    <FolhaCheia titulo={editando ? "Editar projeto" : "Novo projeto de compra"} formId={formId} onFechar={onFechar} salvando={salvando}>
      <form id={formId} onSubmit={salvar} noValidate>
        {erro && (
          <div className="px-5 pt-4">
            <Alerta>{erro}</Alerta>
          </div>
        )}

        <Linha Icone={FaBarsStaggered} idCampo={id("nome")} erro={erros.name}>
          <input
            id={id("nome")}
            aria-label="Nome do projeto"
            placeholder="Nome, ex.: Geladeira nova"
            maxLength={60}
            autoComplete="off"
            value={nome}
            onChange={(e) => setNome(e.target.value)}
            aria-invalid={erros.name ? "true" : undefined}
            aria-describedby={erros.name ? `${id("nome")}-erro` : undefined}
            className={classeCampo}
          />
        </Linha>

        <Linha Icone={FaCreditCard} rotulo="Forma de pagamento" idCampo={id("pagamento")}>
          <SelectLimpo id={id("pagamento")} value={pagamento} onChange={(e) => setPagamento(e.target.value)}>
            <option value="CASH">À vista</option>
            <option value="INSTALLMENTS">Parcelado</option>
          </SelectLimpo>
        </Linha>

        {pagamento === "INSTALLMENTS" && (
          <Linha Icone={FaListOl} rotulo="Número de parcelas" idCampo={id("parcelas")} erro={erros.installments}>
            <SelectLimpo id={id("parcelas")} erro={erros.installments} value={parcelas} onChange={(e) => setParcelas(e.target.value)}>
              {Array.from({ length: 24 }, (_, i) => i + 1).map((n) => (
                <option key={n} value={n}>
                  {n}x
                </option>
              ))}
            </SelectLimpo>
          </Linha>
        )}

        <div className="flex min-h-[60px] items-center gap-4 border-b border-slate-100 px-5 py-2">
          <FaTriangleExclamation aria-hidden="true" className="w-6 shrink-0 text-xl text-slate-500" />
          <Interruptor texto="Pode piorar / urgente" descricao="Só um destaque no card: a ordem continua sendo a prioridade da lista." ligado={urgente} onMudar={setUrgente} className="min-w-0 flex-1" />
        </div>

        {/* Itens */}
        <fieldset className="border-b border-slate-100 px-5 py-4">
          <legend className="sr-only">Itens</legend>
          <div className="flex items-center justify-between gap-2">
            <p className="font-medium text-slate-800">Itens (opcional)</p>
            {itens.length > 0 && <p className="text-sm font-bold text-slate-900">Total: {formatarReais(totalItens)}</p>}
          </div>
          <ul className="mt-2 space-y-3">
            {itens.map((i, n) => (
              <li key={i.chave} className="rounded-2xl bg-soft p-3">
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <label htmlFor={id(`item-nome-${i.chave}`)} className="sr-only">
                      Nome do item {n + 1}
                    </label>
                    <input
                      id={id(`item-nome-${i.chave}`)}
                      placeholder="Item, ex.: Cama"
                      maxLength={80}
                      autoComplete="off"
                      value={i.nome}
                      onChange={(e) => mudarItem(i.chave, "nome", e.target.value)}
                      className={`${classeCampo} rounded-lg bg-white px-3 text-base`}
                    />
                    {erros[`items.${n}.name`] && <p className="mt-1 text-sm text-red-600">{erros[`items.${n}.name`]}</p>}
                  </div>
                  <button type="button" onClick={() => setItens((l) => l.filter((x) => x.chave !== i.chave))} className={botaoIcone} aria-label={`Remover item ${i.nome || n + 1}`}>
                    <FaTrashCan aria-hidden="true" className="text-slate-500" />
                  </button>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <label className="flex items-center gap-2 text-sm text-slate-600">
                    Qtd.
                    <input
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={999}
                      value={i.quantidade}
                      onChange={(e) => mudarItem(i.chave, "quantidade", e.target.value)}
                      className="w-16 rounded-lg bg-white px-2 py-1 text-base text-slate-900 focus:outline-none focus-visible:ring-4 focus-visible:ring-primary/20"
                    />
                  </label>
                  <label className="flex min-w-0 flex-1 items-center gap-1 text-sm text-slate-600">
                    Preço unit. R$
                    <input
                      inputMode="numeric"
                      placeholder="0,00"
                      value={i.preco}
                      onChange={(e) => mudarItem(i.chave, "preco", mascarar(e.target.value))}
                      className="w-full min-w-0 rounded-lg bg-white px-2 py-1 text-base text-slate-900 focus:outline-none focus-visible:ring-4 focus-visible:ring-primary/20"
                    />
                  </label>
                </div>
                {(erros[`items.${n}.unitPrice`] || erros[`items.${n}.quantity`]) && <p className="mt-1 text-sm text-red-600">{erros[`items.${n}.unitPrice`] || erros[`items.${n}.quantity`]}</p>}
              </li>
            ))}
          </ul>
          <button type="button" onClick={() => setItens((l) => [...l, novoItem()])} className="mt-3 inline-flex min-h-11 items-center gap-2 rounded-full px-3 font-bold text-primary hover:bg-soft">
            <FaPlus aria-hidden="true" /> Adicionar item
          </button>
        </fieldset>

        {itens.length === 0 && (
          <Linha Icone={FaMoneyBill1} rotulo="Valor estimado (sem itens)" idCampo={id("estimado")} erro={erros.estimatedAmount}>
            <span aria-hidden="true" className="mr-1 text-lg font-bold text-primary">
              R$
            </span>
            <input
              id={id("estimado")}
              inputMode="numeric"
              autoComplete="off"
              placeholder="0,00"
              value={estimado}
              onChange={(e) => setEstimado(mascarar(e.target.value))}
              aria-invalid={erros.estimatedAmount ? "true" : undefined}
              aria-describedby={erros.estimatedAmount ? `${id("estimado")}-erro` : undefined}
              className={`${classeCampo} text-xl font-bold text-primary`}
            />
          </Linha>
        )}

        <Linha Icone={FaAlignLeft} rotulo="Descrição (opcional)" idCampo={id("descricao")}>
          <textarea
            id={id("descricao")}
            rows={2}
            maxLength={500}
            value={descricao}
            onChange={(e) => setDescricao(e.target.value)}
            placeholder="Ex.: a atual está fazendo barulho"
            className={`${classeCampo} resize-none text-base`}
          />
        </Linha>

        <div className="mx-5 mt-5 flex items-start gap-3 rounded-2xl bg-blue-50 p-4 text-sm text-blue-900">
          <FaCircleInfo aria-hidden="true" className="mt-0.5 shrink-0 text-lg text-blue-600" />
          <p>
            O total é a soma dos itens (ou o valor estimado). O app sugere o <strong>melhor mês para comprar</strong> com base na sua folga dos últimos meses. Marcar como comprado não cria lançamento.
          </p>
        </div>
      </form>
    </FolhaCheia>
  );
}

export default FormProjetoCompra;
