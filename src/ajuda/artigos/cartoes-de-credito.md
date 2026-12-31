---
titulo: Cartões de crédito
categoria: Cartões de crédito
ordem: 7
resumo: Fechamento, vencimento, em qual fatura cai cada compra, parcelas e como pagar a fatura.
palavras: conferir fatura, conferência da fatura, aviso de vencimento, alerta de fatura, lembrete, editar compra fatura paga, tag não salva, cartão, cartao de credito, fatura, limite, fechamento, vencimento, melhor dia de compra, parcela, parcelado, compra em andamento, ajustar parcela, valor da parcela, centavos, diferença de centavos, bater com o banco, pagar fatura, desfazer pagamento, despesa cartão, subcategoria, tags, observações, anexo, ignorar
relacionados: conferir-extrato, lancamentos, alertas-por-email, transferencias, orcamentos, perguntas-frequentes, campos-extras-do-lancamento, calendario
---

## Cadastrar um cartão

1. No menu, abra **Cartões de crédito** e toque para criar um **Novo cartão de crédito**.
2. Preencha **Nome do cartão**, **Bandeira**, **Limite (R$)**, **Dia de fechamento** e **Dia de vencimento**.
3. Se quiser, escolha a **Conta de pagamento da fatura** (a conta de onde você costuma pagar).
4. Toque em **Criar cartão**.

> O **"melhor dia de compra"** que o banco informa é o **Dia de fechamento** no app.

## Em qual fatura cai cada compra

- Compra **antes** do dia de fechamento: entra na fatura que está aberta.
- Compra **no dia do fechamento ou depois**: vai para a **fatura seguinte**.
- A fatura é identificada pelo **mês do vencimento**. Ex.: fecha dia 3 e vence dia 10 de dezembro = "Fatura de dezembro".

Se precisar, você pode **escolher a fatura manualmente** no formulário da compra, de 1 mês antes até 2 meses depois.

## Ver as compras da fatura

Na tela da fatura, cada compra aparece no mesmo formato da lista de **Lançamentos**: na primeira linha, a descrição com o selo da parcela (ex.: 2/3) ou de **Estorno** e o valor; na segunda, a data e a categoria; na terceira, quem lançou (quando o espaço é compartilhado). Toque na compra para editar.

## Lançar uma compra no cartão

1. Toque no botão **+** e escolha **Despesa cartão**.
2. Preencha **Descrição**, **Valor total (R$)**, **Data da compra**, **Cartão** e **Categoria** (não achou a categoria? Toque no **+** ao lado dela para criar na hora).
3. Em **Parcelas**, escolha de **1x a 24x**.
4. Toque em **Salvar compra**.

Nas parcelas, se a divisão não for exata, os centavos extras vão na **1ª parcela**. Cada parcela aparece como **"k/total"** (ex.: 2/10).

## Mais campos da compra no cartão

Além da **Categoria**, a compra tem **Subcategoria** e **Tags**. Em **Mais informações**:

- **Data lançamento** (só informativa);
- **Observações**;
- **Anexos** (foto ou PDF, até 3 MB cada). Ficam na 1ª parcela e continuam lá se você editar a compra;
- **Ignorar em Estatísticas e Gráficos**, **Ignorar em Orçamentos** e **Ignorar em Economia mensal**.

Tags, observações e as opções de ignorar valem para **todas as parcelas**. Veja o que cada campo faz em [Campos extras do lançamento](artigo:campos-extras-do-lancamento).

> A compra no cartão **não tem** multicategorias nem encargos/desconto: o valor é dividido igualmente entre as parcelas, como no banco. Juros do cartão, lance como outra compra (ex.: "Juros do cartão"). Também não tem "Ignorar nos totais" nem "Não efetivar automaticamente".

A fatura aparece no [Calendário](artigo:calendario) no dia do vencimento.

## Ajustar o valor de uma parcela (centavos diferentes do banco)

Às vezes o banco divide os centavos de outro jeito. Exemplo: compra de R$ 600,64 em 2x. O app lança 2x de **R$ 300,32**, mas o banco cobrou a 2/2 de **R$ 300,31**. Para acertar só essa parcela:

1. Abra a **fatura** em que está a parcela e toque na compra.
2. No campo **Valor desta parcela**, digite o valor que veio no banco (ex.: 300,31).
3. Toque em **Ajustar só esta parcela**.

Só essa parcela muda. As outras parcelas e as outras faturas ficam iguais, e o **total da compra** passa a ser a soma das parcelas (no exemplo, R$ 600,63). Quem tem acesso **somente leitura** não pode ajustar. Se a fatura da parcela já tem pagamento, toque em **Desfazer pagamento** antes.

> Depois do ajuste, mudar só descrição, categoria, tags ou observações mantém o valor ajustado. Mas se você mudar o **valor total**, a **data**, a **fatura** ou o **nº de parcelas**, a compra é dividida de novo e o ajuste feito à mão se perde. O app avisa isso na tela de edição.

## Compra parcelada que já estava em andamento

Começou a usar o app com uma compra parcelada pela metade? Ligue **Compra já em andamento**: o app cria **só as parcelas a partir da fatura atual**, sem lançar as que você já pagou. Também dá para usar **Lançar compra em andamento** na tela da fatura.

## Aviso de vencimento por e-mail

Alguns dias antes do vencimento (o padrão é **3 dias**), o Famicash manda um **e-mail** com o valor a pagar da fatura. Sai uma vez por fatura e só se ainda houver valor a pagar. Para ligar, desligar ou mudar os dias, veja [Alertas por e-mail](artigo:alertas-por-email).

## Conferir a fatura com a do banco

Na tela da fatura, toque em **Conferir fatura** e envie o PDF ou os prints da fatura do banco. A IA compara com as compras da fatura e sugere o que criar, corrigir ou excluir. Veja [Conferir extrato e fatura com a IA](artigo:conferir-extrato).

## Pagar a fatura

1. Abra o cartão e a fatura.
2. Toque em **Pagar fatura**, escolha **Pagar com a conta**, o **Valor (R$)** e a **Data do pagamento**.
3. Toque em **Confirmar pagamento**.

O pagamento é uma **transferência da conta para o cartão**. Ele **não conta a despesa duas vezes**: as compras já contaram como despesa quando você lançou cada uma.

> Errou o valor ou a conta? Abra o pagamento e toque em **Desfazer pagamento**, depois pague de novo.

### Editar uma compra de fatura já paga

Com a fatura paga, você ainda pode mudar **Descrição**, **Categoria**, **Subcategoria**, **Tags**, **Observações**, **Data lançamento** e as opções de **Ignorar**. O que **não dá** é mudar **valor**, **data da compra**, **parcelas**, **cartão** ou **fatura**. Para isso, toque em **Desfazer pagamento** antes e pague de novo depois.
