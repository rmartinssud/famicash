import { env } from "../../env.js";

// ─────────────────────────────────────────────
// IA do WhatsApp (assistente, áudio e foto), atrás de uma interface.
//
// O bot só conhece ProvedorIA. Hoje existe um adaptador (Google Gemini), escolhido por
// AI_PROVIDER (padrão "gemini") e ligado só com GEMINI_API_KEY. Para outro provedor
// (ex.: OpenAI): um objeto ProvedorIA novo e um "case" em provedorIA(). Nada no bot muda.
// Sem chave: provedorIA() devolve null; o bot usa o parser de comandos e avisa que áudio e foto chegam em breve.
// sintetizarFala(): voz do assistente (nota de voz). Sem ela (ou se falhar), a resposta vai só em texto.
// conversar(): o assistente (agente.ts) usa function calling. Sem ela (ou se falhar), o bot cai no parser.
// ─────────────────────────────────────────────

// O que a IA tirou do comprovante / nota / foto
export type DadosComprovante = {
  valor: string | null; // "45.90"
  data: string | null; // "AAAA-MM-DD"
  estabelecimento: string | null; // "Supermercado Guanabara"
  categoriaSugerida: string | null; // "Mercado"
  tipo: "INCOME" | "EXPENSE" | null; // comprovante de Pix recebido = receita
};

// O que a IA tirou da foto de uma etiqueta de preço / produto (Compras de mercado)
export type DadosEtiqueta = {
  nome: string | null; // "Arroz Tio João 5 kg"
  preco: string | null; // "27.90" (preço unitário ou por kg)
  unidade: string | null; // "kg", "un", "5 kg"
  precoAtacado?: string | null; // "24.90": preço de cada unidade levando a quantidade mínima
  qtdMinAtacado?: string | null; // "6": "a partir de 6 un"
};

// O que a IA tirou do cupom fiscal (fotos ou vídeo) para a conferência da compra
export type ItemCupom = {
  nome: string;
  quantidade: string; // "2" ou "1.255" (kg)
  precoUnitario: string | null; // "8.79"
  total: string; // "17.58" (já com desconto do item, se houver)
  itemId: string | null; // id do item da lista que é o mesmo produto (a IA casa os nomes), ou null
};
export type DadosCupom = { itens: ItemCupom[]; total: string | null };
export type ArquivoIA = { dados: Buffer; mime: string };

// O que a IA tirou do extrato da conta ou da fatura do cartão (Conferir extrato)
export type LinhaExtrato = {
  data: string; // "AAAA-MM-DD"
  descricao: string;
  valor: string; // "45.90" (sempre positivo)
  entrada: boolean; // true = dinheiro entrou (crédito, estorno); false = saiu (débito, compra)
  transferencia: boolean; // entre contas da própria pessoa ou pagamento de fatura
  categoriaId: string | null; // categoria do espaço sugerida (só receita/despesa)
};
export type DadosExtrato = {
  linhas: LinhaExtrato[];
  inicio: string | null; // período do extrato
  fim: string | null;
  saldoFinal: string | null; // conta: saldo no fim do período ("-12.30" se negativo)
  totalFatura: string | null; // cartão: total da fatura
};
export type ContextoExtrato = {
  tipo: "conta" | "cartao";
  hoje: string;
  categorias: { id: string; nome: string; tipo: "INCOME" | "EXPENSE" }[];
  contas: string[]; // nomes das contas/cartões do espaço (para reconhecer transferências)
  mesFatura?: string | null;
};

// ── Conversa com ferramentas (assistente do WhatsApp) ──
// Formato neutro (não é o do Gemini): cada adaptador traduz para a API dele.

export type ParteConversa =
  | { tipo: "texto"; texto: string; assinatura?: string }
  // assinatura: "thought signature" do Gemini; precisa voltar igual na próxima chamada
  | { tipo: "chamada"; nome: string; args: Record<string, unknown>; assinatura?: string }
  | { tipo: "resultado"; nome: string; conteudo: Record<string, unknown> };

export type MensagemConversa = { papel: "usuario" | "modelo"; partes: ParteConversa[] };

// parametros: esquema no formato OpenAPI (type: "OBJECT", "STRING", ...). Sem parâmetros: deixe de fora.
export type FerramentaIA = { nome: string; descricao: string; parametros?: Record<string, unknown> };

export type PedidoConversa = {
  sistema: string;
  mensagens: MensagemConversa[];
  ferramentas: FerramentaIA[];
  // true = responda só com texto (última volta do loop)
  semFerramentas?: boolean;
  maxTokens?: number;
  sinal?: AbortSignal;
};

export type UsoTokens = { entrada: number; saida: number; total: number };
export type RespostaConversa = { partes: ParteConversa[]; uso: UsoTokens | null; motivo?: string };

// Voz sintetizada (TTS). audio: WAV ou PCM cru (16-bit, mono); o bot converte para OGG/Opus com o ffmpeg.
export type FalaSintetizada = {
  audio: Buffer;
  mime: string; // "audio/wav" ou "audio/L16;codec=pcm;rate=24000"
  modelo: string;
  tokens?: UsoTokens | null;
};

export interface ProvedorIA {
  nome: string;
  // Assistente: conversa com chamadas de ferramenta (function calling). Opcional: sem ela, o bot usa o parser.
  conversar?(pedido: PedidoConversa): Promise<RespostaConversa>;
  // Áudio → texto (pt-BR), para passar pelo mesmo parser do texto
  transcrever(audio: Buffer, mime: string): Promise<string>;
  // Foto de cupom, nota ou comprovante → dados estruturados
  lerComprovante(imagem: Buffer, mime: string, contexto: { hoje: string; categorias: string[]; legenda?: string }): Promise<DadosComprovante>;
  // Foto de etiqueta de preço (gôndola) ou do produto → nome, preço e unidade. Opcional.
  lerEtiqueta?(imagem: Buffer, mime: string): Promise<DadosEtiqueta>;
  // Fotos (várias) ou um vídeo curto do cupom fiscal → itens e total, casando com os itens da lista. Opcional.
  lerCupom?(arquivos: ArquivoIA[], itensDaLista: { id: string; nome: string }[]): Promise<DadosCupom>;
  // Extrato da conta ou fatura do cartão (PDF ou fotos) → lançamentos, período e saldo/total. Opcional.
  lerExtrato?(arquivos: ArquivoIA[], contexto: ContextoExtrato): Promise<DadosExtrato>;
  // Texto → fala em pt-BR (nota de voz). Opcional: sem ela, o assistente responde só em texto.
  sintetizarFala?(texto: string, opcoes?: { sinal?: AbortSignal }): Promise<FalaSintetizada>;
}

export class ErroIA extends Error {
  constructor(
    message: string,
    public status = 0,
  ) {
    super(message);
    this.name = "ErroIA";
  }
}

// ── Google Gemini ─────────────────────────────

// Alias do Flash mais recente (o Google atualiza sozinho). Para fixar uma versão: GEMINI_MODEL.
export const MODELO_GEMINI_PADRAO = "gemini-flash-latest";
const URL_GEMINI = "https://generativelanguage.googleapis.com/v1beta/models";
// Voz: Gemini 3.8 Flash TTS (ai.google.dev/gemini-api/docs/speech-generation). Mais barato: gemini-3.8-flash-lite-tts.
export const MODELO_TTS_PADRAO = "gemini-3.8-flash-tts";
// Voz pré-pronta (o idioma é detectado pelo texto). "Sulafat" = calorosa. Lista na documentação do Gemini.
export const VOZ_TTS_PADRAO = "Sulafat";

type ParteGemini = {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  functionCall?: { name: string; args?: Record<string, unknown> };
  functionResponse?: { name: string; response: Record<string, unknown> };
};

type RespostaGemini = {
  candidates?: { content?: { parts?: ParteGemini[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number; totalTokenCount?: number };
  error?: { message?: string };
};

// Formato neutro → partes do Gemini
function paraGemini(p: ParteConversa): ParteGemini {
  if (p.tipo === "texto") return { text: p.texto, ...(p.assinatura ? { thoughtSignature: p.assinatura } : {}) };
  if (p.tipo === "chamada") return { functionCall: { name: p.nome, args: p.args }, ...(p.assinatura ? { thoughtSignature: p.assinatura } : {}) };
  return { functionResponse: { name: p.nome, response: p.conteudo } };
}

// Partes do Gemini → formato neutro (pensamentos internos ficam de fora)
function doGemini(partes: ParteGemini[]): ParteConversa[] {
  const saida: ParteConversa[] = [];
  for (const p of partes) {
    if (p.functionCall?.name) {
      saida.push({ tipo: "chamada", nome: p.functionCall.name, args: p.functionCall.args ?? {}, ...(p.thoughtSignature ? { assinatura: p.thoughtSignature } : {}) });
    } else if (typeof p.text === "string" && !p.thought) {
      saida.push({ tipo: "texto", texto: p.text, ...(p.thoughtSignature ? { assinatura: p.thoughtSignature } : {}) });
    }
  }
  return saida;
}

type OpcoesGemini = { modeloTts?: string; voz?: string; modeloVisao?: string };

// Etiqueta de preço: modelo mais barato (Flash-Lite). Para fixar outro: GEMINI_VISION_MODEL.
export const MODELO_VISAO_PADRAO = "gemini-flash-lite-latest";

export function criarProvedorGemini(chave: string, modelo = MODELO_GEMINI_PADRAO, { modeloTts = MODELO_TTS_PADRAO, voz = VOZ_TTS_PADRAO, modeloVisao = MODELO_VISAO_PADRAO }: OpcoesGemini = {}): ProvedorIA {
  async function gerar(partes: Record<string, unknown>[], esquema?: Record<string, unknown>, qualModelo = modelo, tempo = 45_000) {
    const r = await fetch(`${URL_GEMINI}/${encodeURIComponent(qualModelo)}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": chave },
      body: JSON.stringify({
        contents: [{ role: "user", parts: partes }],
        generationConfig: {
          temperature: 0,
          ...(esquema ? { responseMimeType: "application/json", responseSchema: esquema } : {}),
        },
      }),
      signal: AbortSignal.timeout(tempo),
    });
    const corpo = (await r.json().catch(() => ({}))) as RespostaGemini;
    if (!r.ok) throw new ErroIA(corpo.error?.message ?? `Gemini respondeu ${r.status}`, r.status);
    if (corpo.promptFeedback?.blockReason) throw new ErroIA(`Gemini bloqueou: ${corpo.promptFeedback.blockReason}`);
    const texto = (corpo.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join("").trim();
    if (!texto) throw new ErroIA("Gemini não devolveu texto.");
    return texto;
  }

  const arquivo = (dados: Buffer, mime: string) => ({ inline_data: { mime_type: mime, data: dados.toString("base64") } });

  return {
    nome: "gemini",
    async sintetizarFala(texto, { sinal } = {}) {
      // generateContent com saída em áudio. O texto vai como transcrição literal (sem instruções de estilo).
      const r = await fetch(`${URL_GEMINI}/${encodeURIComponent(modeloTts)}:generateContent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": chave },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: texto }] }],
          generationConfig: {
            responseModalities: ["AUDIO"],
            speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voz } } },
          },
        }),
        signal: sinal ?? AbortSignal.timeout(30_000),
      });
      const corpo = (await r.json().catch(() => ({}))) as RespostaGemini;
      if (!r.ok) throw new ErroIA(corpo.error?.message ?? `Gemini TTS respondeu ${r.status}`, r.status);
      const partes = (corpo.candidates?.[0]?.content?.parts ?? []) as (ParteGemini & {
        inlineData?: { mimeType?: string; data?: string };
        inline_data?: { mime_type?: string; data?: string };
      })[];
      const p = partes.find((x) => x.inlineData?.data || x.inline_data?.data);
      const dados = p?.inlineData?.data ?? p?.inline_data?.data;
      if (!dados) throw new ErroIA("Gemini TTS não devolveu áudio.");
      const u = corpo.usageMetadata;
      return {
        audio: Buffer.from(dados, "base64"),
        mime: p?.inlineData?.mimeType ?? p?.inline_data?.mime_type ?? "audio/L16;codec=pcm;rate=24000",
        modelo: modeloTts,
        tokens: u ? { entrada: u.promptTokenCount ?? 0, saida: u.candidatesTokenCount ?? 0, total: u.totalTokenCount ?? 0 } : null,
      };
    },
    async conversar({ sistema, mensagens, ferramentas, semFerramentas, maxTokens = 2048, sinal }) {
      const r = await fetch(`${URL_GEMINI}/${encodeURIComponent(modelo)}:generateContent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": chave },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: sistema }] },
          contents: mensagens.map((m) => ({ role: m.papel === "usuario" ? "user" : "model", parts: m.partes.map(paraGemini) })),
          ...(ferramentas.length
            ? {
                tools: [{ functionDeclarations: ferramentas.map((f) => ({ name: f.nome, description: f.descricao, ...(f.parametros ? { parameters: f.parametros } : {}) })) }],
                toolConfig: { functionCallingConfig: { mode: semFerramentas ? "NONE" : "AUTO" } },
              }
            : {}),
          generationConfig: { temperature: 0.4, maxOutputTokens: maxTokens },
        }),
        signal: sinal ?? AbortSignal.timeout(45_000),
      });
      const corpo = (await r.json().catch(() => ({}))) as RespostaGemini;
      if (!r.ok) throw new ErroIA(corpo.error?.message ?? `Gemini respondeu ${r.status}`, r.status);
      if (corpo.promptFeedback?.blockReason) throw new ErroIA(`Gemini bloqueou: ${corpo.promptFeedback.blockReason}`);
      const candidato = corpo.candidates?.[0];
      const u = corpo.usageMetadata;
      return {
        partes: doGemini(candidato?.content?.parts ?? []),
        uso: u ? { entrada: u.promptTokenCount ?? 0, saida: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0), total: u.totalTokenCount ?? 0 } : null,
        motivo: candidato?.finishReason,
      };
    },
    async transcrever(audio, mime) {
      const texto = await gerar([
        {
          text:
            "Transcreva este áudio em português do Brasil, exatamente como foi falado, sem comentar nada. " +
            "Escreva valores em números com vírgula para centavos (ex.: 45,90) e datas como dd/mm. " +
            "Responda só com a transcrição.",
        },
        arquivo(audio, mime),
      ]);
      return texto.replace(/^["“]|["”]$/g, "").trim();
    },
    async lerEtiqueta(imagem, mime) {
      const esquema = {
        type: "OBJECT",
        properties: {
          nome: { type: "STRING", nullable: true, description: "Nome do produto com marca e tamanho, ex.: Arroz Tio João 5 kg" },
          preco: { type: "STRING", nullable: true, description: "Preço à vista do produto (ou por kg), só números com ponto: 27.90" },
          unidade: { type: "STRING", nullable: true, description: "kg quando o preço é por quilo; senão o tamanho/peso da embalagem (ex.: 1 L, 500 g) ou null" },
          precoAtacado: { type: "STRING", nullable: true, description: "Preço de CADA unidade no atacado (ex.: 'a partir de 6 un R$ 24,90' → 24.90), ou null se não houver" },
          qtdMinAtacado: { type: "STRING", nullable: true, description: "Quantidade mínima para o preço de atacado (ex.: 6), ou null" },
        },
        required: ["nome", "preco", "unidade", "precoAtacado", "qtdMinAtacado"],
      };
      const texto = await gerar(
        [
          {
            text:
              "Esta é uma foto tirada num supermercado do Brasil: a etiqueta de preço da prateleira, a tela do consultor de preço (leitor de código de barras) ou o próprio produto. " +
              "Extraia o nome do produto e o preço. Se houver preço normal e preço promocional/clube, use o preço que qualquer cliente paga à vista. " +
              "Ignore preço por litro/kg de referência quando houver o preço da embalagem, exceto quando o produto é vendido a granel (aí use o preço por kg e unidade kg). " +
              "Muitas etiquetas mostram também preço de atacado (ex.: 'a partir de 6 un R$ 24,90' ou 'leve 3 pague R$ X cada'): " +
              "nesse caso preco = preço de 1 unidade, precoAtacado = preço de cada unidade no atacado e qtdMinAtacado = quantidade mínima. Se o atacado vier como total do pacote, divida pela quantidade. " +
              "Se não der para ler, use null.",
          },
          arquivo(imagem, mime),
        ],
        esquema,
        modeloVisao,
      );
      let bruto: Record<string, unknown>;
      try {
        bruto = JSON.parse(texto.replace(/^```(?:json)?|```$/g, "").trim());
      } catch {
        throw new ErroIA("Gemini devolveu um JSON inválido.");
      }
      return normalizarEtiqueta(bruto);
    },
    async lerCupom(arquivos, itensDaLista) {
      const esquema = {
        type: "OBJECT",
        properties: {
          itens: {
            type: "ARRAY",
            items: {
              type: "OBJECT",
              properties: {
                nome: { type: "STRING", description: "Descrição do item como está no cupom" },
                quantidade: { type: "STRING", description: "Quantidade (ou peso em kg), números com ponto: 2 ou 1.255" },
                precoUnitario: { type: "STRING", nullable: true, description: "Valor unitário, números com ponto" },
                total: { type: "STRING", description: "Valor total do item já com desconto do item, números com ponto" },
                itemId: { type: "STRING", nullable: true, description: "id do item da lista que é o MESMO produto, ou null" },
              },
              required: ["nome", "quantidade", "precoUnitario", "total", "itemId"],
            },
          },
          total: { type: "STRING", nullable: true, description: "Valor total a pagar do cupom (depois dos descontos), números com ponto" },
        },
        required: ["itens", "total"],
      };
      const lista = itensDaLista.slice(0, 300).map((i) => `${i.id} = ${i.nome.slice(0, 80)}`).join("\n");
      const texto = await gerar(
        [
          {
            text:
              "Você confere cupons fiscais (NFC-e / cupom de supermercado) do Brasil. O conteúdo pode vir em várias fotos (partes de um cupom comprido, em ordem, às vezes com trechos repetidos) ou num vídeo curto passando pelo cupom. " +
              "Liste cada item cobrado UMA vez (não duplique trechos que aparecem em duas fotos), com quantidade, valor unitário e valor total do item. " +
              "Desconto de um item específico: desconte no total daquele item. Itens cancelados no cupom não entram. Use o TOTAL a pagar do cupom (não subtotal nem troco). " +
              "Para cada item, diga em itemId qual item da lista abaixo é o MESMO produto (nomes do cupom são abreviados: 'ARROZ T J 5KG' = 'Arroz Tio João'); se nenhum, null. Não use o mesmo itemId duas vezes, a não ser que o produto apareça em linhas separadas no cupom.\n" +
              `Itens da lista (id = nome):\n${lista || "(lista vazia)"}`,
          },
          ...arquivos.map((a) => arquivo(a.dados, a.mime)),
        ],
        esquema,
        modelo,
        120_000,
      );
      let bruto: Record<string, unknown>;
      try {
        bruto = JSON.parse(texto.replace(/^```(?:json)?|```$/g, "").trim());
      } catch {
        throw new ErroIA("Gemini devolveu um JSON inválido.");
      }
      return normalizarCupom(bruto, new Set(itensDaLista.map((i) => i.id)));
    },
    async lerExtrato(arquivos, { tipo, hoje, categorias, contas, mesFatura }) {
      const esquema = {
        type: "OBJECT",
        properties: {
          linhas: {
            type: "ARRAY",
            items: {
              type: "OBJECT",
              properties: {
                data: { type: "STRING", description: "Data do lançamento AAAA-MM-DD" },
                descricao: { type: "STRING", description: "Descrição como está no extrato" },
                valor: { type: "STRING", description: "Valor sem sinal, números com ponto: 45.90" },
                entrada: { type: "BOOLEAN", description: "true se o dinheiro entrou (crédito, estorno, pagamento recebido); false se saiu" },
                transferencia: { type: "BOOLEAN", description: "true para transferência entre contas da própria pessoa ou pagamento de fatura de cartão" },
                categoriaId: { type: "STRING", nullable: true, description: "id da categoria da lista que melhor combina, ou null" },
              },
              required: ["data", "descricao", "valor", "entrada", "transferencia", "categoriaId"],
            },
          },
          inicio: { type: "STRING", nullable: true, description: "Primeiro dia do período do extrato AAAA-MM-DD" },
          fim: { type: "STRING", nullable: true, description: "Último dia do período do extrato AAAA-MM-DD" },
          saldoFinal: { type: "STRING", nullable: true, description: "Saldo da conta no fim do período, com - se negativo" },
          totalFatura: { type: "STRING", nullable: true, description: "Total da fatura do cartão" },
        },
        required: ["linhas", "inicio", "fim", "saldoFinal", "totalFatura"],
      };
      const cats = categorias.slice(0, 150).map((c) => `${c.id} = ${c.nome.slice(0, 40)} (${c.tipo === "INCOME" ? "receita" : "despesa"})`).join("\n");
      const texto = await gerar(
        [
          {
            text:
              (tipo === "cartao"
                ? `Você confere faturas de cartão de crédito do Brasil${mesFatura ? ` (fatura com vencimento em ${mesFatura})` : ""}. Liste cada compra, tarifa, juros, IOF, estorno e crédito da fatura, UMA vez. Compras são saídas (entrada=false); estornos e créditos são entradas. "Pagamento recebido"/"pagamento de fatura" é transferencia=true. Parcelas: use a data e o valor da parcela que está nesta fatura. Use em totalFatura o total da fatura (não o pagamento mínimo); saldoFinal = null. `
                : "Você confere extratos de conta corrente/carteira do Brasil. Liste cada lançamento (crédito ou débito) UMA vez; ignore linhas de saldo do dia, saldo anterior e bloqueios. saldoFinal = saldo da conta no último dia do extrato. totalFatura = null. ") +
              `Hoje é ${hoje}: complete o ano das datas que vierem sem ano. O conteúdo pode vir em PDF ou em várias fotos (às vezes com trechos repetidos: não duplique). ` +
              `Marque transferencia=true para transferências entre as contas da própria pessoa (contas dela: ${contas.slice(0, 40).join(", ") || "(nenhuma)"}), aplicação/resgate entre essas contas e pagamento de fatura de cartão; Pix para outras pessoas ou empresas NÃO é transferência. ` +
              "Em categoriaId, escolha da lista abaixo a categoria que combina (receita para entradas, despesa para saídas), ou null. Se não for um extrato, devolva linhas vazias.\n" +
              `Categorias (id = nome):\n${cats || "(sem categorias)"}`,
          },
          ...arquivos.map((a) => arquivo(a.dados, a.mime)),
        ],
        esquema,
        modelo,
        120_000,
      );
      let bruto: Record<string, unknown>;
      try {
        bruto = JSON.parse(texto.replace(/^```(?:json)?|```$/g, "").trim());
      } catch {
        throw new ErroIA("Gemini devolveu um JSON inválido.");
      }
      return normalizarExtrato(bruto, new Set(categorias.map((c) => c.id)));
    },
    async lerComprovante(imagem, mime, { hoje, categorias, legenda }) {
      const esquema = {
        type: "OBJECT",
        properties: {
          valor: { type: "STRING", nullable: true, description: "Valor total pago, só números com ponto: 45.90" },
          data: { type: "STRING", nullable: true, description: "Data da compra/pagamento AAAA-MM-DD" },
          estabelecimento: { type: "STRING", nullable: true, description: "Nome da loja, empresa ou pessoa" },
          categoriaSugerida: { type: "STRING", nullable: true, description: "Uma das categorias da lista, ou null" },
          tipo: { type: "STRING", nullable: true, enum: ["INCOME", "EXPENSE"], description: "EXPENSE (gasto) ou INCOME (dinheiro recebido)" },
        },
        required: ["valor", "data", "estabelecimento", "categoriaSugerida", "tipo"],
      };
      const texto = await gerar(
        [
          {
            text:
              `Você lê cupons fiscais, notas, recibos e comprovantes (Pix, boleto, cartão) do Brasil. Hoje é ${hoje}. ` +
              "Extraia o VALOR TOTAL pago (não subtotais nem troco), a data, o estabelecimento e sugira uma categoria " +
              `desta lista (use o nome exato ou null): ${categorias.slice(0, 60).join(", ") || "(sem categorias)"}. ` +
              "Comprovante de Pix/transferência RECEBIDA é INCOME; o resto é EXPENSE. " +
              (legenda ? `Legenda enviada junto: "${legenda.slice(0, 200)}". ` : "") +
              "O arquivo pode ser foto ou PDF (de várias páginas: use o total do comprovante). Se não for um comprovante ou não der para ler o valor, use null em valor.",
          },
          arquivo(imagem, mime),
        ],
        esquema,
      );
      let bruto: Partial<DadosComprovante>;
      try {
        bruto = JSON.parse(texto.replace(/^```(?:json)?|```$/g, "").trim());
      } catch {
        throw new ErroIA("Gemini devolveu um JSON inválido.");
      }
      const valor = typeof bruto.valor === "string" || typeof bruto.valor === "number" ? String(bruto.valor).replace(",", ".") : null;
      return {
        valor: valor && /^\d{1,10}(\.\d{1,2})?$/.test(valor) && Number(valor) > 0 ? Number(valor).toFixed(2) : null,
        data: typeof bruto.data === "string" && /^\d{4}-\d{2}-\d{2}$/.test(bruto.data) ? bruto.data : null,
        estabelecimento: typeof bruto.estabelecimento === "string" && bruto.estabelecimento.trim() ? bruto.estabelecimento.trim().slice(0, 80) : null,
        categoriaSugerida: typeof bruto.categoriaSugerida === "string" && bruto.categoriaSugerida.trim() ? bruto.categoriaSugerida.trim() : null,
        tipo: bruto.tipo === "INCOME" || bruto.tipo === "EXPENSE" ? bruto.tipo : null,
      };
    },
  };
}

// Limpa o que a IA devolveu (preço "27,90" → "27.90"; textos vazios → null)
const txtIA = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
// "R$ 7,49" / 7.49 → "7.49" (ou null)
function valorIA(v: unknown): string | null {
  const p = typeof v === "string" || typeof v === "number" ? String(v).replace(/[^\d,.]/g, "").replace(",", ".") : null;
  return p && /^\d{1,8}(\.\d{1,2})?$/.test(p) && Number(p) > 0 ? Number(p).toFixed(2) : null;
}
// Quantidade: até 3 casas, > 0 (ou null)
function qtdIA(v: unknown): string | null {
  const p = typeof v === "string" || typeof v === "number" ? String(v).replace(/[^\d,.]/g, "").replace(",", ".") : null;
  if (!p || !/^\d{1,4}(\.\d+)?$/.test(p) || Number(p) <= 0) return null;
  return String(Math.round(Number(p) * 1000) / 1000);
}

export function normalizarEtiqueta(bruto: Record<string, unknown>): DadosEtiqueta {
  const preco = valorIA(bruto.preco);
  let atacado = valorIA(bruto.precoAtacado);
  let minimo = qtdIA(bruto.qtdMinAtacado);
  // Atacado só vale com os dois, mínimo de 2 un e mais barato que o unitário
  if (!atacado || !minimo || Number(minimo) < 2 || (preco && Number(atacado) >= Number(preco))) atacado = minimo = null;
  return { nome: txtIA(bruto.nome, 80), preco, unidade: txtIA(bruto.unidade, 20), precoAtacado: atacado, qtdMinAtacado: minimo };
}

export function normalizarCupom(bruto: Record<string, unknown>, idsValidos: Set<string>): DadosCupom {
  const itens: ItemCupom[] = [];
  for (const b of Array.isArray(bruto.itens) ? (bruto.itens as Record<string, unknown>[]).slice(0, 400) : []) {
    const nome = txtIA(b?.nome, 80);
    const total = valorIA(b?.total);
    if (!nome || !total) continue;
    const id = typeof b.itemId === "string" && idsValidos.has(b.itemId) ? b.itemId : null;
    itens.push({ nome, quantidade: qtdIA(b.quantidade) ?? "1", precoUnitario: valorIA(b.precoUnitario), total, itemId: id });
  }
  return { itens, total: valorIA(bruto.total) };
}

const dataIA = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? v : null);
// Saldo pode ser negativo: "-1.234,56" / "R$ -12,30" → "-1234.56"
function saldoIA(v: unknown): string | null {
  if (typeof v !== "string" && typeof v !== "number") return null;
  const t = String(v).trim();
  const neg = t.includes("-") || /^\(.*\)$/.test(t);
  let n = t.replace(/[^\d,.]/g, "");
  if (n.includes(",")) n = n.replace(/\./g, "").replace(",", ".");
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(n)) return null;
  return (neg && Number(n) !== 0 ? "-" : "") + Number(n).toFixed(2);
}

export function normalizarExtrato(bruto: Record<string, unknown>, idsCategorias: Set<string>): DadosExtrato {
  const linhas: LinhaExtrato[] = [];
  for (const b of Array.isArray(bruto.linhas) ? (bruto.linhas as Record<string, unknown>[]).slice(0, 500) : []) {
    const data = dataIA(b?.data);
    const descricao = txtIA(b?.descricao, 120);
    const valor = saldoIA(b?.valor);
    if (!data || !descricao || !valor || Number(valor) === 0) continue;
    linhas.push({
      data,
      descricao,
      valor: Math.abs(Number(valor)).toFixed(2),
      entrada: b.entrada === true,
      transferencia: b.transferencia === true,
      categoriaId: typeof b.categoriaId === "string" && idsCategorias.has(b.categoriaId) ? b.categoriaId : null,
    });
  }
  return { linhas, inicio: dataIA(bruto.inicio), fim: dataIA(bruto.fim), saldoFinal: saldoIA(bruto.saldoFinal), totalFatura: saldoIA(bruto.totalFatura) };
}

// ── Escolha do provedor ───────────────────────

let substituto: ProvedorIA | null | undefined;

// Testes: força um provedor (ou null = sem IA). undefined volta ao normal (env).
export function definirProvedorIA(p: ProvedorIA | null | undefined) {
  substituto = p;
}

export function provedorIA(): ProvedorIA | null {
  if (substituto !== undefined) return substituto;
  const qual = env.AI_PROVIDER || "gemini";
  switch (qual) {
    case "gemini":
      return env.GEMINI_API_KEY
        ? criarProvedorGemini(env.GEMINI_API_KEY, env.GEMINI_MODEL || MODELO_GEMINI_PADRAO, {
            modeloTts: env.GEMINI_TTS_MODEL || MODELO_TTS_PADRAO,
            voz: env.GEMINI_TTS_VOICE || VOZ_TTS_PADRAO,
            modeloVisao: env.GEMINI_VISION_MODEL || MODELO_VISAO_PADRAO,
          })
        : null;
    default:
      return null;
  }
}
