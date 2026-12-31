import { useRef, useState } from "react";
import { FaCamera, FaImages, FaReceipt, FaXmark, FaCircleCheck, FaTriangleExclamation, FaPlus, FaScaleBalanced } from "react-icons/fa6";
import Modal from "./Modal.jsx";
import Alerta from "../../auth/Alerta.jsx";
import { cartao, botaoSecundario } from "./estilos.js";
import { formatarReais } from "../../lib/api.js";
import { reduzirParaLeitura } from "../../lib/otimizarImagem.js";

// ─────────────────────────────────────────────
// Conferência do cupom fiscal (planos pagos): fotos do cupom (várias, para cupom comprido)
// ou um vídeo curto. A IA lê os itens e o servidor compara com a lista. Nada é guardado:
// só o resumo da comparação fica na lista.
// ─────────────────────────────────────────────

const MAX_FOTOS = 8;
const MAX_VIDEO_MB = 20;
const MAX_VIDEO_S = 30;
const botaoPrimario = "inline-flex min-h-11 items-center justify-center gap-2 rounded-full bg-primary px-5 font-bold text-white hover:bg-primary-dark focus:outline-none focus-visible:ring-4 focus-visible:ring-primary/30 disabled:opacity-60";

const paraBase64 = (blob) =>
  new Promise((ok, falha) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result).split(",")[1] ?? "");
    r.onerror = () => falha(new Error("Não foi possível ler o arquivo."));
    r.readAsDataURL(blob);
  });

// Duração do vídeo em segundos (null se o navegador não conseguir ler)
const duracaoDoVideo = (arquivo) =>
  new Promise((ok) => {
    const url = URL.createObjectURL(arquivo);
    const v = document.createElement("video");
    v.preload = "metadata";
    v.onloadedmetadata = () => {
      URL.revokeObjectURL(url);
      ok(Number.isFinite(v.duration) ? v.duration : null);
    };
    v.onerror = () => {
      URL.revokeObjectURL(url);
      ok(null);
    };
    v.src = url;
  });

export function FolhaCupom({ lista, onFechar, onConferido }) {
  const [arquivos, setArquivos] = useState([]); // File[] (fotos) ou [File] (vídeo)
  const [erro, setErro] = useState("");
  const [enviando, setEnviando] = useState(false);
  const camera = useRef(null);
  const galeria = useRef(null);
  const ehVideo = (a) => a.type.startsWith("video/");
  const temVideo = arquivos.some(ehVideo);

  async function adicionar(e) {
    const novos = [...(e.target.files ?? [])];
    e.target.value = "";
    if (!novos.length) return;
    setErro("");
    const video = novos.find(ehVideo);
    if (video) {
      if (novos.length > 1 || arquivos.length) return setErro("Envie só um vídeo, ou só fotos.");
      if (video.size > MAX_VIDEO_MB * 1024 * 1024) return setErro(`O vídeo pode ter até ${MAX_VIDEO_MB} MB. Grave um vídeo mais curto (até ${MAX_VIDEO_S} segundos).`);
      const s = await duracaoDoVideo(video);
      if (s && s > MAX_VIDEO_S + 2) return setErro(`O vídeo pode ter até ${MAX_VIDEO_S} segundos.`);
      return setArquivos([video]);
    }
    if (temVideo) return setErro("Envie só um vídeo, ou só fotos.");
    const todas = [...arquivos, ...novos];
    if (todas.length > MAX_FOTOS) return setErro(`Até ${MAX_FOTOS} fotos por conferência.`);
    setArquivos(todas);
  }

  async function conferir() {
    if (!arquivos.length) return setErro("Fotografe o cupom (ou escolha um vídeo).");
    setEnviando(true);
    setErro("");
    try {
      const files = [];
      for (const a of arquivos) {
        const blob = ehVideo(a) ? a : await reduzirParaLeitura(a, 2000, 0.85);
        files.push({ mime: blob.type || a.type || "image/jpeg", data: await paraBase64(blob) });
      }
      const r = await fetch(`/api/grocery-lists/${lista.id}/receipt-check`, {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ files }),
      });
      const dados = await r.json().catch(() => null);
      if (!r.ok) throw new Error(dados?.error ?? "Não consegui conferir o cupom.");
      setArquivos([]); // nada fica guardado no celular nem no servidor
      onConferido(dados);
    } catch (falha) {
      setErro(falha.message);
      setEnviando(false);
    }
  }

  return (
    <Modal titulo="Conferir cupom fiscal" onFechar={onFechar}>
      <div className="space-y-4">
        <Alerta>{erro}</Alerta>
        <p className="text-slate-700">
          Fotografe o cupom impresso depois de pagar. Cupom comprido: tire várias fotos, de cima para baixo (até {MAX_FOTOS}). Ou envie um vídeo curto passando pelo cupom (até {MAX_VIDEO_S} s).
        </p>
        <p className="text-sm text-slate-500">O app compara o que o caixa cobrou com os itens com preço da lista. As fotos e o vídeo não são guardados.</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={enviando || temVideo || arquivos.length >= MAX_FOTOS} onClick={() => camera.current.click()} className={botaoSecundario}>
            <FaCamera aria-hidden="true" /> {arquivos.length ? "Mais uma foto" : "Tirar foto"}
          </button>
          <button type="button" disabled={enviando || temVideo} onClick={() => galeria.current.click()} className={botaoSecundario}>
            <FaImages aria-hidden="true" /> Escolher fotos ou vídeo
          </button>
        </div>
        {arquivos.length > 0 && (
          <ul aria-label="Arquivos do cupom" className="space-y-1">
            {arquivos.map((a, i) => (
              <li key={`${a.name}-${i}`} className="flex items-center justify-between gap-2 rounded-xl bg-soft px-3 py-2 text-sm">
                <span className="min-w-0 truncate">{ehVideo(a) ? "Vídeo do cupom" : `Foto ${i + 1}`}</span>
                <button type="button" disabled={enviando} onClick={() => setArquivos((l) => l.filter((_, j) => j !== i))} className="min-h-9 px-2 text-slate-500" aria-label={`Tirar ${ehVideo(a) ? "o vídeo" : `a foto ${i + 1}`}`}>
                  <FaXmark aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex justify-end">
          <button type="button" disabled={enviando || !arquivos.length} onClick={conferir} className={botaoPrimario}>
            <FaReceipt aria-hidden="true" />
            {enviando ? "Conferindo..." : "Conferir"}
          </button>
        </div>
      </div>
      <input ref={camera} type="file" accept="image/*" capture="environment" onChange={adicionar} className="hidden" aria-hidden="true" tabIndex={-1} />
      <input ref={galeria} type="file" accept="image/*,video/mp4,video/quicktime,video/webm" multiple onChange={adicionar} className="hidden" aria-hidden="true" tabIndex={-1} />
    </Modal>
  );
}

const TIPOS = {
  preco: "Cobrado com outro preço",
  quantidade: "Quantidade diferente",
  fora_da_lista: "Cobrado, mas não está na lista",
  nao_cobrado: "Na lista, mas não foi cobrado",
};

const qtd = (q) => String(Number(q)).replace(".", ",");

// Resultado guardado na lista (só o resumo)
// onAcao(indexes, action): "add" (vira item da lista), "contest" (não comprei) ou "uncontest"
// onAjustar(apply): ajusta a lista para bater com o valor pago (true) ou desfaz (false)
export function ResultadoCupom({ conferencia, quando, onApagar, onAcao, onAjustar }) {
  const c = conferencia;
  const dif = Number(c.difference);
  const [ocupado, setOcupado] = useState(false);
  const [erroAcao, setErroAcao] = useState("");
  const faltantes = c.differences.map((d, i) => (d.kind === "fora_da_lista" && !d.contested ? i : -1)).filter((i) => i >= 0);
  const contestadas = c.differences.filter((d) => d.contested || d.kind === "preco" || d.kind === "quantidade").length;
  const semItem = Number(c.unexplained ?? 0);
  const ajuste = Number(c.adjustment ?? 0);
  async function agirAjuste(apply) {
    setOcupado(true);
    setErroAcao("");
    try {
      await onAjustar(apply);
    } catch (falha) {
      setErroAcao(falha.message);
    } finally {
      setOcupado(false);
    }
  }
  async function agir(indexes, action) {
    setOcupado(true);
    setErroAcao("");
    try {
      await onAcao(indexes, action);
    } catch (falha) {
      setErroAcao(falha.message);
    } finally {
      setOcupado(false);
    }
  }
  return (
    <section aria-label="Conferência do cupom" className={`${cartao} mt-5`}>
      <div className="flex items-start gap-2">
        {c.ok ? <FaCircleCheck aria-hidden="true" className="mt-1 shrink-0 text-xl text-emerald-600" /> : <FaTriangleExclamation aria-hidden="true" className="mt-1 shrink-0 text-xl text-amber-600" />}
        <div className="min-w-0 flex-1">
          <h2 className="font-heading text-lg font-bold text-slate-900">{c.ok ? "O cupom bate com a lista" : `Conferência do cupom: ${c.differences.length} ${c.differences.length === 1 ? "diferença" : "diferenças"}`}</h2>
          <p className="text-sm text-slate-600">
            Cupom {formatarReais(c.receiptTotal)} · Lista {formatarReais(c.listTotal)}
            {Math.abs(dif) >= 0.01 && (
              <strong className={dif > 0 ? "text-red-700" : "text-emerald-700"}> · {dif > 0 ? `pagou ${formatarReais(dif)} a mais` : `pagou ${formatarReais(-dif)} a menos`}</strong>
            )}
          </p>
          {quando && <p className="text-xs text-slate-500">Conferido em {new Date(quando).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}</p>}
        </div>
      </div>
      <Alerta>{erroAcao}</Alerta>
      {Math.abs(semItem) >= 0.01 && (
        <div className="mt-3 rounded-2xl bg-amber-50 p-3 text-sm text-slate-700">
          <p className="font-bold text-slate-900">
            {formatarReais(Math.abs(semItem))} {semItem > 0 ? "a mais" : "a menos"} no cupom sem um item que explique
          </p>
          <p className="mt-1">
            {c.unexplainedHint === "leitura"
              ? `A soma dos itens lidos (${formatarReais(c.itemsSum)}) não fecha com o total impresso (${formatarReais(c.receiptTotal)}): algum item, desconto ou acréscimo não foi lido. Confira o cupom de novo com fotos mais nítidas, ou ajuste.`
              : "Costuma ser arredondamento de item vendido por peso (kg), um desconto ou um centavo de troco. O que vale é o valor pago no cupom."}
          </p>
          {onAjustar && (
            <button type="button" disabled={ocupado} onClick={() => agirAjuste(true)} className={`${botaoSecundario} mt-2`}>
              <FaScaleBalanced aria-hidden="true" /> Ajustar para o valor pago ({formatarReais(c.receiptTotal)})
            </button>
          )}
        </div>
      )}
      {Math.abs(ajuste) >= 0.01 && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-soft p-3 text-sm">
          <span className="text-slate-700">
            Ajuste para bater com o cupom: <strong className="text-slate-900">{ajuste > 0 ? "+" : "−"} {formatarReais(Math.abs(ajuste))}</strong> (já no total)
          </span>
          {onAjustar && (
            <button type="button" disabled={ocupado} onClick={() => agirAjuste(false)} className="min-h-11 px-2 font-bold text-slate-600 underline">
              Desfazer ajuste
            </button>
          )}
        </div>
      )}
      {onAcao && faltantes.length > 0 && (
        <p className="mt-3 text-sm text-slate-700">
          Itens do cupom que não estavam na lista (sacola, algo que esqueceu de registrar): toque em <strong>Adicionar à lista</strong> e o total é atualizado. Se não comprou, toque em <strong>Não comprei</strong>.
        </p>
      )}
      {onAcao && faltantes.length > 1 && (
        <div className="mt-2">
          <button type="button" disabled={ocupado} onClick={() => agir(faltantes, "add")} className={botaoSecundario}>
            <FaPlus aria-hidden="true" /> Adicionar todos ({faltantes.length})
          </button>
        </div>
      )}
      {c.differences.length > 0 && (
        <ul className="mt-3 divide-y divide-slate-100">
          {c.differences.map((d, i) => (
            <li key={i} className="py-2 text-sm">
              <p className="font-bold text-slate-900">{d.name}</p>
              <p className="text-slate-600">
                {TIPOS[d.kind]}
                {d.kind === "preco" && `: lista ${formatarReais(d.expected)}, cupom ${formatarReais(d.charged)}`}
                {d.kind === "quantidade" && `: lista ${qtd(d.expectedQty)}, cupom ${qtd(d.chargedQty)} (${formatarReais(d.charged)})`}
                {d.kind === "fora_da_lista" && `: ${formatarReais(d.charged)}`}
                {d.kind === "nao_cobrado" && `: ${formatarReais(d.expected)}`}
              </p>
              {d.receiptName && d.kind !== "fora_da_lista" && <p className="text-xs text-slate-500">No cupom: {d.receiptName}</p>}
              {d.contested && <p className="mt-1 inline-block rounded-full bg-red-50 px-2 py-0.5 text-xs font-bold text-red-700">Não comprei · contestar no balcão</p>}
              {onAcao && d.kind === "fora_da_lista" && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {d.contested ? (
                    <button type="button" disabled={ocupado} onClick={() => agir([i], "uncontest")} className="min-h-11 px-2 text-sm font-bold text-slate-600 underline">
                      Desfazer
                    </button>
                  ) : (
                    <>
                      <button type="button" disabled={ocupado} onClick={() => agir([i], "add")} className={botaoSecundario}>
                        <FaPlus aria-hidden="true" /> Adicionar à lista
                      </button>
                      <button type="button" disabled={ocupado} onClick={() => agir([i], "contest")} className="min-h-11 rounded-full px-4 text-sm font-bold text-red-700 hover:bg-red-50">
                        Não comprei
                      </button>
                    </>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {!c.ok && contestadas > 0 && <p className="mt-3 text-sm text-slate-600">Cobrança de item que não comprou, quantidade maior ou preço diferente? Mostre esta tela no balcão de atendimento do mercado.</p>}
      {!c.ok && <p className="mt-2 text-sm text-slate-600">Esqueceu algo que o cupom não mostrou? Use Adicionar item. Quando estiver tudo certo, finalize a compra.</p>}
      {onApagar && (
        <div className="mt-2 flex justify-end">
          <button type="button" onClick={onApagar} className="min-h-11 px-2 text-sm font-bold text-slate-500 underline">
            Apagar conferência
          </button>
        </div>
      )}
    </section>
  );
}
