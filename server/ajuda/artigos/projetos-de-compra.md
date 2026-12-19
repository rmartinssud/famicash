---
titulo: Projetos de compra
categoria: Planejamento
ordem: 10.2
resumo: Liste o que a casa precisa comprar, em ordem de prioridade, e veja o melhor mês para cada compra (à vista ou parcelada) com base na sua folga.
palavras: projeto, projetos, projetos de compra, compra, compras, comprar, lista de compras, quando comprar, melhor mês, melhor mes, parcelar, parcelado, à vista, a vista, prioridade, urgente, pode piorar, folga, sobra, teto da parcela, reserva de emergência, geladeira, móveis, notebook, comprado, arquivar
relacionados: objetivos, orcamentos, cartoes-de-credito, planos, planejamento
---

Um projeto de compra é algo que a casa quer ou precisa comprar: uma geladeira nova, o quarto das crianças, um notebook. Você lista os projetos em **ordem de prioridade** e o app sugere o **melhor mês para comprar** cada um, sem apertar o orçamento.

Fica no menu, em **Planejar → Projetos de compra**.

## Criar um projeto

Toque no **+** e preencha:

- **Nome** (ex.: "Geladeira nova").
- **Forma de pagamento**: **À vista** ou **Parcelado** (de 1 a 24 parcelas).
- **Pode piorar / urgente** (opcional): só um destaque no card. Quem manda na ordem é a prioridade da lista.
- **Itens** (opcional): nome, quantidade e preço unitário estimado. O total do projeto é a soma dos itens.
- **Valor estimado**: quando o projeto não tem itens, informe só o valor total.
- **Descrição** (opcional).

Um projeto novo entra no **fim da fila**. Use as setas **↑** e **↓** do card para mudar a prioridade: o primeiro da lista é o mais importante.

## Como o app escolhe o melhor mês

O cálculo é feito sempre do mesmo jeito, sem inteligência artificial:

1. **Folga do mês**: a média das **receitas** menos a média das **despesas** dos **últimos 3 meses completos** (ou dos que você tiver, se o espaço for mais novo). Valem as mesmas regras do Resumo: só lançamentos efetivados, compras no cartão no mês da fatura, sem transferências, sem ajustes de saldo e sem os lançamentos marcados com **Ignorar nos totais**. As parcelas de compras parceladas ficam de fora da média, porque as parcelas futuras entram mês a mês (assim nada conta duas vezes).
2. **Cada um dos próximos 12 meses** (a partir do mês que vem) começa com essa folga e desconta:
   - as **parcelas de cartão já lançadas** com fatura naquele mês;
   - as **despesas pendentes ou agendadas** daquele mês (as fixas mensais e as repetidas já estão na média, então não contam de novo);
   - o **aporte da reserva de emergência**, se você escolheu um objetivo para isso (veja abaixo).
3. Os projetos **planejados** usam essa folga **na ordem de prioridade**:
   - **À vista**: o app vai juntando a folga a partir do mês que vem até cobrir o total. O mês sugerido é aquele em que o valor fecha, e o card mostra quanto **guardar por mês** até lá.
   - **Parcelado**: o mês sugerido é o primeiro em que a parcela fica dentro do **teto** (padrão: **30% da folga**) em **todos** os meses das parcelas. Essas parcelas ficam reservadas para que o próximo projeto não conte com o mesmo dinheiro.

### Meses com planejamento ativo

Quando um mês tem um [Planejamento](artigo:planejamento) **ativo**, o cálculo usa a **folga planejada** desse mês (receitas − fixas − variáveis − reserva − objetivos do planejamento) no lugar da média dos últimos 3 meses. As parcelas de cartão e as despesas agendadas continuam sendo descontadas. A tela avisa quantos meses têm planejamento ativo. E, no Planejamento, cada mês mostra os projetos sugeridos para ele.

O card mostra, por exemplo, **Melhor mês: março/2027 · 4x de R$ 375,00** e um motivo curto, como "Em fevereiro/2027 a folga fica apertada por causa de parcelas já lançadas".

Quando o projeto não cabe em nenhum começo dos próximos 12 meses, o card avisa **Não cabe nos próximos 12 meses** e explica o porquê. Experimente mais parcelas, um valor menor ou subir a prioridade dele.

### Quando não aparecem datas

- **Ainda não há um mês completo de lançamentos**: o app precisa de pelo menos um mês fechado para calcular a folga.
- **Folga zero ou negativa**: se as despesas foram iguais ou maiores que as receitas, não dá para sugerir quando comprar. O app mostra um aviso no lugar das datas.

## Configurar o planejamento

Toque na **engrenagem** ao lado do título:

- **Teto da parcela**: quanto da folga do mês uma parcela pode ocupar (de 5% a 100%; padrão 30%).
- **Reserva de emergência** (opcional): escolha um dos seus [objetivos](artigo:objetivos). Enquanto ele não chega à meta, o aporte mensal sai da folga antes das compras. Com data alvo, vale o "guardar por mês" do objetivo; sem data, o que falta dividido por 12 meses.

## Comprado, arquivado e excluído

- **Marcar como comprado**: o projeto vai para a aba **Comprados**. Isso **não cria lançamento**: registre a compra em Lançamentos ou no cartão como sempre.
- **Arquivar**: tira o projeto da fila sem apagar (aba **Arquivados**).
- **Voltar a planejar**: devolve o projeto para o fim da fila.
- **Excluir**: só para projetos comprados ou arquivados. Não dá para desfazer.

## Quem pode mexer

Dono e membros do espaço criam, editam e reordenam. Quem tem acesso **somente leitura** vê a lista e as sugestões, mas não altera.

## Limite do plano

No plano **Grátis**, o espaço pode ter até **2 projetos de compra planejados** ao mesmo tempo. Comprados e arquivados não contam. Nos planos **Família** e **Família+** é ilimitado. Veja [Planos](artigo:planos).
