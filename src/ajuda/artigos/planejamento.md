---
titulo: Planejamento do mês e do trimestre
categoria: Planejamento
ordem: 10.3
resumo: Planeje receitas, despesas fixas e variáveis, reserva de emergência, objetivos e compras do mês ou do trimestre, e acompanhe o previsto × realizado.
palavras: planejamento, planejar, planejar o mês, planejamento mensal, planejamento trimestral, trimestre, previsto, realizado, previsto x realizado, folga, folga prevista, sobra, receitas previstas, despesas fixas, despesas variáveis, parcelas comprometidas, reserva de emergência, aporte, objetivos, projetos de compra, sugestão, gerar sugestão, ativar, encerrar, rascunho
relacionados: orcamentos, objetivos, projetos-de-compra, planos, cartoes-de-credito, lancamentos
---

O **Planejamento** monta o mês (ou os próximos 3 meses) antes de eles acontecerem: quanto vai entrar, quanto vai sair, quanto vai para a reserva de emergência e para os objetivos, e quanto sobra. Depois, mês a mês, o app mostra o **previsto × realizado**.

Fica no menu, em **Planejar → Planejamento**. O cálculo é sempre o mesmo, sem inteligência artificial.

## Criar um planejamento

1. Toque no **+**.
2. Escolha **Mensal** (1 mês) ou **Trimestral** (3 meses seguidos).
3. Escolha o **mês inicial** (do mês atual até 12 meses à frente) e toque em **Criar planejamento**.

O planejamento nasce como **rascunho**, já com uma sugestão de valores (veja abaixo). Ajuste o que quiser e toque em **Salvar alterações**.

O planejamento **trimestral** está nos planos **Família** e **Família+**. No **Grátis**, o planejamento é só mensal e com **1 ativo por vez**. Veja [Planos](artigo:planos).

## As linhas de cada mês

- **Receitas previstas**: por categoria de receita.
- **Despesas fixas**: as repetidas e fixas mensais, por categoria.
- **Despesas variáveis**: o resto dos gastos, por categoria.
- **Parcelas já comprometidas** (automático, só leitura): as parcelas de cartão com fatura naquele mês e as despesas avulsas já agendadas (pendentes).
- **Reserva de emergência** (obrigatória): o quanto vai para a reserva no mês. Pode ser **R$ 0,00**, mas a linha sempre aparece. Ligue a um [objetivo](artigo:objetivos) para ver **quanto falta para a meta**. O padrão é o objetivo de reserva escolhido nas configurações dos [Projetos de compra](artigo:projetos-de-compra).
- **Objetivos** (opcional): aportes planejados em outros objetivos ativos.
- **Projetos de compra** (automático, só leitura): os projetos cuja sugestão cai naquele mês, com o valor à vista ou a parcela.

**Folga prevista = receitas − (fixas + variáveis + parcelas + reserva + objetivos + projetos).** Quando ela fica negativa, o mês aparece em **vermelho**: o plano gasta mais do que entra.

No computador os meses ficam **lado a lado**; no celular, em **abas**.

## Gerar sugestão

O botão **Gerar sugestão** (só no rascunho) preenche tudo de novo:

- **Média dos últimos 3 meses completos** por categoria (ou dos meses que você tiver), com as mesmas regras do Resumo: só lançamentos efetivados, compras no cartão no mês da fatura, sem transferências, sem ajustes de saldo e sem os marcados com **Ignorar nos totais**. Subcategorias somam na categoria-pai.
- **Fixas e receitas repetidas**: se o mês já tem lançamentos repetidos ou fixos agendados na categoria, vale o valor agendado.
- **Variáveis**: se a categoria tem um [orçamento](artigo:orcamentos) mensal com meta fixa no mês, vale a meta do orçamento.
- **Parcelas** de compras parceladas ficam de fora da média: elas entram sozinhas em **Parcelas já comprometidas**.
- **Reserva**: o aporte mensal da reserva (com data alvo, o "guardar por mês" do objetivo; sem data, o que falta dividido por 12), sem passar do que falta.
- **Objetivos**: o "guardar por mês" dos objetivos ativos com data alvo.

Gerar de novo substitui os valores digitados.

## Ativar e encerrar

- **Ativar**: o rascunho passa a valer. Um mês só pode estar em **um planejamento ativo**: se o mês já está em outro ativo, encerre o outro antes.
- Um planejamento **ativo** ainda pode ser ajustado (toque em **Salvar alterações**).
- **Encerrar**: o planejamento fica só para consulta e libera a vaga do plano.
- **Excluir**: apaga o planejamento (não mexe em nenhum lançamento).

## Previsto × realizado

Durante e depois do mês, cada linha mostra o **realizado** com uma **barra de progresso**, como nos Orçamentos:

- Receitas e despesas pelas regras do Resumo. Despesas repetidas e fixas contam nas **fixas**; parcelas de compras parceladas, em **parcelas**; o resto, nas **variáveis**.
- Gastos em categorias que não estavam no plano aparecem como **fora do plano**.
- **Reserva** e **objetivos**: depósitos menos retiradas feitos no mês.
- **Folga real** = receitas − todas as despesas efetivadas − aportes feitos.

Uma despesa avulsa agendada fica em **parcelas já comprometidas** enquanto está pendente; quando é efetivada, passa a contar nas variáveis.

## Planejamento e Projetos de compra

Quando um mês tem planejamento **ativo**, o cálculo do **melhor mês** dos [Projetos de compra](artigo:projetos-de-compra) usa a **folga planejada** desse mês (receitas − fixas − variáveis − reserva − objetivos) no lugar da média dos últimos 3 meses. As parcelas de cartão e as despesas agendadas continuam sendo descontadas como antes. Rascunhos e planejamentos encerrados não mudam nada.

## Início

Com um planejamento ativo no mês atual, o Início mostra o cartão **Planejamento do mês**, com a folga prevista, a folga real e os gastos do mês em relação ao planejado.

## Quem pode mexer

Dono e membros criam, ajustam, ativam e encerram. Quem tem acesso **somente leitura** só vê.
