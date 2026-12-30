import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { FaPlus, FaBasketShopping, FaChevronRight } from "react-icons/fa6";
import AppLayout from "./AppLayout.jsx";
import BotaoAjuda from "./componentes/BotaoAjuda.jsx";
import Alternador from "./componentes/Alternador.jsx";
import { cartao } from "./componentes/estilos.js";
import BarraMeta from "./componentes/BarraMeta.jsx";
import { useMe } from "./useMe.js";
import Alerta from "../auth/Alerta.jsx";
import { api, enviarJson, formatarReais } from "../lib/api.js";

const dataBr = (iso) => new Date(iso).toLocaleDateString("pt-BR");

// Tela "Compras de mercado": listas ativas (a família usa ao vivo no supermercado) e o histórico
function ComprasMercado() {
  const { erroMe, podeEditar } = useMe();
  const navigate = useNavigate();
  const [busca, setBusca] = useSearchParams();
  const aba = busca.get("aba") === "FINISHED" ? "FINISHED" : "ACTIVE";
  const [dados, setDados] = useState(null);
  const [erro, setErro] = useState("");
  const [criando, setCriando] = useState(false);

  const carregar = useCallback(() => {
    setErro("");
    api(`/grocery-lists?status=${aba}`)
      .then((r) => setDados({ ...r, aba }))
      .catch((e) => setErro(e.message));
  }, [aba]);

  useEffect(() => {
    carregar();
  }, [carregar]);

  async function nova() {
    setCriando(true);
    setErro("");
    try {
      const l = await api("/grocery-lists", enviarJson("POST", {}));
      navigate(`/app/compras-de-mercado/${l.id}`);
    } catch (e) {
      setErro(e.message);
      setCriando(false);
    }
  }

  const atual = dados?.aba === aba ? dados : null;
  const botaoNova = podeEditar && aba === "ACTIVE" && (
    <button
      type="button"
      onClick={nova}
      disabled={criando}
      className="inline-flex min-h-11 items-center gap-2 rounded-full bg-primary px-5 font-bold text-white hover:bg-primary-dark focus:outline-none focus-visible:ring-4 focus-visible:ring-primary/30 disabled:opacity-60"
    >
      <FaPlus aria-hidden="true" />
      {criando ? "Criando..." : "Nova compra"}
    </button>
  );

  return (
    <AppLayout semBotaoNovo>
      <Alerta>{erroMe || erro}</Alerta>

      <div className="flex items-center gap-1">
        <h1 className="min-w-0 flex-1 font-heading text-2xl font-bold text-slate-900 md:text-4xl">Compras de mercado</h1>
        <BotaoAjuda artigo="compras-de-mercado" assunto="compras de mercado" />
      </div>

      <Alternador
        legenda="Situação das compras"
        nome="aba-mercado"
        esconderLegenda
        opcoes={[
          { valor: "ACTIVE", texto: "Em andamento" },
          { valor: "FINISHED", texto: "Finalizadas" },
        ]}
        valor={aba}
        onMudar={(v) => setBusca({ aba: v }, { replace: true })}
        className="mt-4 max-w-md"
      />

      {!atual && !erro && (
        <p role="status" className="mt-6 text-slate-500">
          Carregando...
        </p>
      )}

      {atual && atual.lists.length === 0 && (
        <section className={`${cartao} mt-6 text-center`}>
          <FaBasketShopping aria-hidden="true" className="mx-auto text-4xl text-primary" />
          <h2 className="mt-3 font-heading text-xl font-bold text-slate-900">{aba === "ACTIVE" ? "Nenhuma compra em andamento" : "Nenhuma compra finalizada"}</h2>
          {aba === "ACTIVE" && (
            <p className="mx-auto mt-2 max-w-md text-slate-600">
              Monte a lista em casa digitando só o nome dos itens. No mercado, toque no item e fotografe a etiqueta (ou digite o preço): o total aparece na hora, com preço de atacado quando vale a pena.
            </p>
          )}
          {botaoNova && <div className="mt-5">{botaoNova}</div>}
        </section>
      )}

      {atual && atual.lists.length > 0 && (
        <>
          {botaoNova && <div className="mt-5">{botaoNova}</div>}
          <ul className="mt-5 space-y-3">
            {atual.lists.map((l) => (
              <li key={l.id}>
                <Link to={`/app/compras-de-mercado/${l.id}`} className={`${cartao} flex items-center gap-3 !p-4 hover:ring-2 hover:ring-primary/30 sm:!p-5`}>
                  <div className="min-w-0 flex-1">
                    <h2 className="truncate font-heading text-lg font-bold text-slate-900">{l.name}</h2>
                    <p className="text-sm text-slate-600">
                      <strong className="text-slate-900">{formatarReais(l.total)}</strong> · {l.itemCount === 1 ? "1 item" : `${l.itemCount} itens`}
                      {l.pendingCount > 0 && l.status === "ACTIVE" ? ` (${l.pendingCount} a comprar)` : ""} ·{" "}
                      {l.status === "FINISHED" ? `finalizada em ${dataBr(l.finishedAt)}` : `desde ${dataBr(l.createdAt)}`}
                    </p>
                    {l.budget && <BarraMeta lista={l} compacta />}
                  </div>
                  <FaChevronRight aria-hidden="true" className="shrink-0 text-slate-400" />
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </AppLayout>
  );
}

export default ComprasMercado;
