import { useEffect, useId, useMemo, useState } from "react";
import Modal from "./Modal.jsx";
import CampoSelect from "./CampoSelect.jsx";
import BotaoNovaCategoria from "./BotaoNovaCategoria.jsx";
import BotaoApagar from "./BotaoApagar.jsx";
import Campo from "../../auth/Campo.jsx";
import BotaoEnviar from "../../auth/BotaoEnviar.jsx";
import Alerta from "../../auth/Alerta.jsx";
import { api, enviarJson, errosPorCampo, formatarReais } from "../../lib/api.js";
import { mascarar, paraApi, paraCampo } from "../../lib/dinheiro.js";
import { dataLocal, hoje, nomeDoMes, somarMes } from "../../lib/datas.js";
import { faturaAtual } from "../../lib/cartoes.js";
import { filhasDe, principais, comNovaCategoria } from "../../lib/categorias.js";

// Estorno / reembolso de uma compra no cartão de crédito.
// Entra como crédito na fatura escolhida (valor negativo), abatendo o total e liberando o limite.
// Para assinaturas/parcelamentos cancelados com estorno único, permite lançar a soma dos meses restantes na fatura atual.
function ModalEstornoCartao({ compra = null, estorno = null, cartao = null, faturaPadrao = "", onFechar, onSalvo }) {
  const editando = Boolean(estorno);
  const ids = useId();

  const faturaDoCartao = cartao?.closingDay ? faturaAtual(cartao) : "";
  const faturaBase = estorno?.invoiceMonth || faturaPadrao || faturaDoCartao || compra?.invoiceMonth || hoje().slice(0, 7);

  const [categorias, setCategorias] = useState([]);
  const [valor, setValor] = useState(() => {
    if (estorno) return paraCampo(Math.abs(Number(estorno.amount)));
    const primeira = compra?.installments?.[0]?.amount ?? "";
    return primeira ? paraCampo(primeira) : "";
  });
  const [descricao, setDescricao] = useState(() => {
    if (estorno) return estorno.description;
    const nome = compra?.description ?? "";
    return nome ? `Estorno: ${nome}`.slice(0, 120) : "Estorno";
  });
  const [faturaMes, setFaturaMes] = useState(faturaBase);
  const [data, setData] = useState(() => (estorno ? dataLocal(estorno.date) : hoje()));
  const [categoriaId, setCategoriaId] = useState("");
  const [subcategoriaId, setSubcategoriaId] = useState("");
  const [notas, setNotas] = useState(() => estorno?.notes ?? "");

  const [erros, setErros] = useState({});
  const [erro, setErro] = useState("");
  const [salvando, setSalvando] = useState(false);
  const [apagando, setApagando] = useState(false);

  useEffect(() => {
    api("/categories?type=EXPENSE")
      .then((lista) => {
        setCategorias(lista);
        const catId = estorno?.category?.id ?? compra?.categoryId ?? "";
        if (!catId) return;
        const cat = lista.find((c) => c.id === catId);
        if (cat?.parentId) {
          setCategoriaId(cat.parentId);
          setSubcategoriaId(cat.id);
        } else if (cat) {
          setCategoriaId(cat.id);
        }
      })
      .catch((e) => setErro(e.message));
  }, [estorno, compra]);

  const mesesFatura = useMemo(() => {
    const lista = [];
    for (let i = -6; i <= 6; i++) lista.push(somarMes(faturaBase, i));
    return lista;
  }, [faturaBase]);

  // Atalhos para compras parceladas / recorrentes (ex.: assinatura anual estornada de uma vez)
  const resumoParcelas = useMemo(() => {
    const lista = compra?.installments ?? [];
    if (lista.length <= 1) return null;
    const daFatura = lista.find((p) => p.invoiceMonth === compra.invoiceMonth) ?? lista[0];
    const restantes = lista.filter((p) => p.invoiceMonth >= faturaBase);
    const somaRestantes = (restantes.length ? restantes : lista).reduce((s, p) => s + Number(p.amount), 0);
    return {
      uma: Number(daFatura.amount),
      restantesQtd: (restantes.length ? restantes : lista).length,
      somaRestantes,
    };
  }, [compra, faturaBase]);

  const subcategorias = filhasDe(categorias, categoriaId);

  async function salvar(e) {
    e.preventDefault();
    const quantia = paraApi(valor);
    const novosErros = {};
    if (!quantia || Number(quantia) <= 0) novosErros.amount = "Digite um valor maior que zero.";
    if (!descricao.trim()) novosErros.description = "Escreva uma descrição.";
    if (!data) novosErros.date = "Escolha a data.";
    if (!faturaMes) novosErros.invoiceMonth = "Escolha a fatura.";
    setErros(novosErros);
    setErro("");
    if (Object.keys(novosErros).length) return;

    const body = {
      amount: quantia,
      invoiceMonth: faturaMes,
      date: data,
      description: descricao.trim(),
      categoryId: subcategoriaId || categoriaId || null,
      notes: notas.trim() || null,
    };

    setSalvando(true);
    try {
      if (editando) {
        await api(`/card-expenses/refunds/${estorno.id}`, enviarJson("PATCH", body));
      } else {
        await api(`/card-expenses/${compra.purchaseId}/refund`, enviarJson("POST", body));
      }
      onSalvo();
    } catch (falha) {
      setErros(errosPorCampo(falha));
      setErro(falha.message);
      setSalvando(false);
    }
  }

  async function apagar() {
    setApagando(true);
    try {
      await api(`/card-expenses/refunds/${estorno.id}`, { method: "DELETE" });
      onSalvo();
    } catch (falha) {
      setErro(falha.message);
      setApagando(false);
    }
  }

  return (
    <Modal titulo={editando ? "Editar estorno no cartão" : "Estornar / Reembolsar compra"} onFechar={onFechar}>
      <form onSubmit={salvar} noValidate className="space-y-5">
        <Alerta>{erro}</Alerta>

        {resumoParcelas && (
          <div className="space-y-2 rounded-2xl bg-soft p-3.5 text-sm text-slate-700">
            <p className="font-bold text-slate-900">Compra com {compra.installments.length} parcelas/meses</p>
            <p>
              Você pode estornar só uma parcela ou lançar o estorno único dos meses restantes na fatura escolhida (as cobranças mensais continuam nas
              faturas futuras).
            </p>
            <div className="flex flex-wrap gap-2 pt-1">
              <button
                type="button"
                onClick={() => setValor(paraCampo(resumoParcelas.uma))}
                className="rounded-full border border-primary/30 bg-white px-3 py-1.5 text-xs font-bold text-primary transition hover:bg-primary/5"
              >
                1 parcela ({formatarReais(resumoParcelas.uma)})
              </button>
              <button
                type="button"
                onClick={() => setValor(paraCampo(resumoParcelas.somaRestantes))}
                className="rounded-full border border-primary/30 bg-white px-3 py-1.5 text-xs font-bold text-primary transition hover:bg-primary/5"
              >
                Restantes ({resumoParcelas.restantesQtd}x = {formatarReais(resumoParcelas.somaRestantes)})
              </button>
            </div>
          </div>
        )}

        <Campo
          label="Valor do estorno (R$)"
          inputMode="numeric"
          autoComplete="off"
          placeholder="0,00"
          value={valor}
          onChange={(e) => setValor(mascarar(e.target.value))}
          erro={erros.amount}
          className="[&_input]:text-2xl [&_input]:font-bold"
        />

        <Campo
          label="Descrição"
          maxLength={120}
          autoComplete="off"
          placeholder="Ex.: Estorno: Canva"
          value={descricao}
          onChange={(e) => setDescricao(e.target.value)}
          erro={erros.description}
        />

        <div className="grid grid-cols-2 gap-3">
          <CampoSelect label="Fatura do estorno" value={faturaMes} onChange={(e) => setFaturaMes(e.target.value)} erro={erros.invoiceMonth}>
            {mesesFatura.map((m) => (
              <option key={m} value={m}>
                {nomeDoMes(m)}
                {m === faturaDoCartao ? " (atual)" : ""}
              </option>
            ))}
          </CampoSelect>
          <Campo label="Data do estorno" type="date" value={data} onChange={(e) => setData(e.target.value)} erro={erros.date} />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <CampoSelect
            label="Categoria"
            className="min-w-0"
            acao={
              <BotaoNovaCategoria
                tipo="EXPENSE"
                onCriada={(nova) => {
                  // Entra na lista e já vem escolhida; o resto do formulário fica igual
                  setCategorias((lista) => comNovaCategoria(lista, nova));
                  setCategoriaId(nova.id);
                  setSubcategoriaId("");
                }}
              />
            }
            value={categoriaId}
            onChange={(e) => {
              setCategoriaId(e.target.value);
              setSubcategoriaId("");
            }}
            erro={erros.categoryId}
          >
            <option value="">Sem categoria</option>
            {principais(categorias, "EXPENSE").map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </CampoSelect>
          <CampoSelect
            label="Subcategoria"
            className="min-w-0"
            value={subcategoriaId}
            disabled={subcategorias.length === 0}
            onChange={(e) => setSubcategoriaId(e.target.value)}
          >
            <option value="">{subcategorias.length ? "Nenhuma" : "Sem subcategorias"}</option>
            {subcategorias.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </CampoSelect>
        </div>

        <div>
          <label htmlFor={`${ids}-notas`} className="mb-2 block font-medium text-slate-800">
            Observações
          </label>
          <textarea
            id={`${ids}-notas`}
            rows={2}
            maxLength={1000}
            placeholder="Ex.: Cancelamento anual com estorno dos meses restantes"
            value={notas}
            onChange={(e) => setNotas(e.target.value)}
            className="w-full resize-y rounded-2xl border border-slate-300 bg-white px-4 py-3 text-base text-slate-900 placeholder:text-slate-400 focus:border-primary focus:outline-none focus:ring-4 focus:ring-primary/20"
          />
          {erros.notes && <p className="mt-2 text-sm text-red-600">{erros.notes}</p>}
        </div>

        <Alerta tipo="info">
          O estorno reduz o total da fatura escolhida, libera o limite do cartão e abate o gasto da categoria nos relatórios.
        </Alerta>

        <BotaoEnviar texto={editando ? "Salvar estorno" : "Confirmar estorno"} carregando={salvando} textoCarregando="Salvando..." className="w-full" />

        {editando && (
          <div className="flex justify-center">
            <BotaoApagar
              texto="Apagar estorno"
              pergunta="Apagar este estorno da fatura? Isso não pode ser desfeito."
              onConfirmar={apagar}
              carregando={apagando}
            />
          </div>
        )}
      </form>
    </Modal>
  );
}

export default ModalEstornoCartao;
