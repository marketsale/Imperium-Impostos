# Política comercial e fechamento

O fechamento mensal só pode ser ativado quando todos os campos abaixo estiverem configurados no ambiente seguro da aplicação:

- unidade faturável: `consulta_concluida`, `item` ou `simulacao_documento`;
- preço unitário em centavos, sem valores fracionários ou formatação monetária;
- regra para repetição técnica e nova consulta;
- planos, franquias, excedentes e limites, quando aplicáveis;
- política de cancelamento e estorno;
- prazo de retenção do histórico;
- associação de cada empresa do boleto ao cliente e serviço de cobrança;
- fuso horário empresarial e dia de execução.

Até a configuração e homologação desses itens, o sistema oferece somente `close-preview`. Nenhuma cobrança é criada automaticamente e nenhum registro histórico é marcado como faturado.

Quando habilitado, o fechamento deve:

1. considerar inclusivamente o primeiro e o último dia do mês calendário anterior;
2. incluir apenas consultas com resultado válido e situação faturável;
3. excluir falhas técnicas e repetições técnicas;
4. consolidar por empresa/cliente com detalhamento dos itens;
5. usar chave idempotente por empresa e competência;
6. registrar o identificador da cobrança e os itens vinculados;
7. permitir prévia, aprovação manual e reprocessamento seguro.

O modo padrão é deliberadamente fechado (`disabled`) para evitar cobrança sem preço ou associação de cadastro aprovada.

O template de configuração está em `env.example`; ele contém somente nomes e valores seguros de referência. Senhas, tokens e certificados continuam fora do repositório.

Com a política completa, `POST /api/billing/close` calcula a quantidade de consultas `BILLABLE`, cria uma única cobrança consolidada, grava a chave `close:<empresa>:<competência>` e marca os registros como `BILLED`. A repetição da mesma competência retorna a cobrança já registrada.
