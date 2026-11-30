# Operação atual

## Publicação

- URL: `https://impostos.imperiummarecontabil.com.br`
- Serviço: `imperium-impostos`
- Diretório: `/opt/imperium-impostos`
- Porta local: `127.0.0.1:3002`
- Usuário do serviço: `imperium-impostos`
- Health check: `/api/health`
- Readiness: `/api/ready` (verifica impostos, cobrança e TaxEngine sem expor configuração)
- Dados auditáveis: `/var/lib/imperium-impostos/consultations.json`

O proxy usa HTTPS no Nginx e o serviço de cobrança permanece isolado em `127.0.0.1:3001`.

O catálogo NCM é armazenado em `/var/lib/imperium-impostos/ncm-official.json`, baixado da fonte oficial do Portal Único Siscomex. A atualização deve substituir o arquivo, validar JSON e reiniciar o serviço; se a fonte estiver indisponível, a última cópia válida permanece em uso.

O histórico é copiado diariamente pelo timer `imperium-impostos-backup.timer` para `/var/backups/imperium-impostos`, com retenção local de 14 dias. O serviço de backup foi executado com sucesso na homologação.

O timer `imperium-impostos-monitor.timer` verifica `/api/ready` a cada cinco minutos e registra `readiness-ok` ou `readiness-failed` no journal. A restauração foi validada em cópia temporária do backup mais recente, sem sobrescrever o histórico ativo.

Com a política homologada, o timer `imperium-impostos-close.timer` executa o fechamento no dia 1º às 02:30 (fuso da VPS), usando o mês calendário anterior. A execução é idempotente por empresa e competência; falhas ficam no journal com `close-failed`.

A política necessária para ativar cobrança automática está em [`POLITICA_COMERCIAL.md`](POLITICA_COMERCIAL.md). O modo atual permanece somente prévia.

Deploy controlado: validar `node --check server.js`, publicar o commit no repositório, copiar o artefato para `/opt/imperium-impostos`, reiniciar `imperium-impostos`, verificar `/api/health` e `/api/ready`, e preservar o arquivo anterior para rollback.

## Contratos publicados

- `POST /api/portal/request-code` e `POST /api/portal/verify-code`: reutilizados do portal de clientes do sistema de boletos.
- `GET /api/ncm?code=XXXXXXXX`: consulta estrutural autenticada, sem inventar tratamento fiscal.
- `GET /api/ncm/search?q=...`: sugestões por descrição, sempre marcadas como confirmação obrigatória e não faturáveis.
- `GET /api/consultations`: histórico da empresa autenticada.
- `GET /api/consumption?month=YYYY-MM`: consumo da empresa, separando registros faturáveis e não faturáveis.
- `GET /api/consultations/:id`: consulta individual isolada por empresa.
- `POST /api/simulations`: contrato fail-closed; retorna `INCOMPLETE` ou `UNSUPPORTED` sem calcular quando não há motor oficial.

## Contrato da simulação IBS/CBS

O primeiro cenário integrado aceita exatamente um item. O vínculo entre o cliente do boleto e a empresa numérica do TaxEngine é resolvido por `TAX_ENGINE_COMPANY_MAP_JSON`; `taxEngineEmpresaId` no payload é reservado para homologação e substitui o mapa quando informado.

Exemplo mínimo (valores monetários como strings decimais):

```json
{
  "taxEngineEmpresaId": 1,
  "regime": "REGULAR",
  "referenceDate": "2026-11-30",
  "items": [{"ncm": "01012100", "value": "100.00"}],
  "ufOrigem": "SP",
  "ufDestino": "SP"
}
```

O adaptador converte o contrato para `TaxIbsCbsAmountRequest` do `Projeto-Imperium/TaxEngine`, incluindo IBS/CBS, contexto econômico, candidatos e descartadas. Falhas de validação ou rejeição do motor ficam registradas no histórico como `INCOMPLETE`; nunca são apresentadas como cálculo concluído.

Cada registro mantém `billingStatus`: `BILLABLE` somente quando há resposta válida de uma fonte/motor suportado; falhas, sugestões e cenários não suportados ficam `NOT_BILLABLE`.
- `POST /api/billing/charges`: ponte idempotente para o sistema de cobrança.
- `GET /api/billing/policy`: mostra somente o estado não sensível da política de cobrança.
- `POST /api/billing/close`: fechamento protegido por configuração; retorna `preview_only` enquanto preço, unidade e vínculos não estiverem aprovados.
- `GET /api/billing/close-preview?month=YYYY-MM`: prévia mensal sem emissão automática.
- `GET /api/reports/:id.pdf`: comprovante regenerável da consulta original.

## Gates ainda obrigatórios antes de ativação fiscal/financeira

1. Cadastrar fonte oficial versionada de NCM, CST/cClassTrib, vigência e fundamentos.
2. Integrar motor oficial regular e Simples Nacional com contrato de versão e cobertura.
3. Definir preços, unidade faturável, planos, franquias, excedentes e política de repetição técnica.
4. Homologar payload e idempotência contra o `Imperium-Boletos` com dados de teste.
5. Implementar fechamento automático somente após prévia, aprovação e reprocessamento seguro.
6. Adicionar testes de isolamento, concorrência, recuperação e restauração do histórico.

Enquanto esses gates não forem satisfeitos, resultados sem fonte/motor permanecem explicitamente não suportados e o fechamento permanece somente em prévia.
