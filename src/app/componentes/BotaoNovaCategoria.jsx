import { useState } from "react";
import { createPortal } from "react-dom";
import { FaPlus } from "react-icons/fa6";
import { FormCategoria } from "../Categorias.jsx";
import { useMe } from "../useMe.js";

// Botão "+" ao lado do campo Categoria dos formulários de lançamento (como no Racon):
// abre a janela "Nova categoria" sem sair do formulário. O tipo (despesa/receita) vem do formulário.
// onCriada recebe a categoria criada, para o formulário colocar na lista e já deixar escolhida.
// Quem só visualiza (VIEWER) não cria categorias: o botão não aparece.
function BotaoNovaCategoria({ tipo, onCriada, className = "" }) {
  const { podeEditar } = useMe();
  const [aberta, setAberta] = useState(false);
  if (!podeEditar) return null;

  return (
    <>
      <button
        type="button"
        onClick={() => setAberta(true)}
        aria-label="Criar categoria"
        title="Criar categoria"
        className={`inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-lg text-slate-600 transition hover:bg-soft focus:outline-none focus-visible:ring-4 focus-visible:ring-primary/30 ${className}`}
      >
        <FaPlus aria-hidden="true" />
      </button>
      {/* Fora do <form> do lançamento (formulário dentro de formulário não vale no HTML) */}
      {aberta &&
        createPortal(
          <FormCategoria
            tipoInicial={tipo}
            tipoFixo
            onFechar={() => setAberta(false)}
            onSalvo={(nova) => {
              setAberta(false);
              if (nova) onCriada(nova);
            }}
          />,
          document.body,
        )}
    </>
  );
}

export default BotaoNovaCategoria;
