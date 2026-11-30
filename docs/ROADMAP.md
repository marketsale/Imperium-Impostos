# Roadmap de execução — impostos

## Fase 0 — Descoberta e decisões (iniciada)

- [x] Repositório privado criado e publicado em `marketsale/Imperium-Impostos`.
- [x] Estado inicial preservado em commit `0e989fb`.
- [x] Confirmar que o repositório não contém aplicação ou integração reutilizável.
- [x] Inspecionar o sistema de cobrança existente.
- [x] Inspecionar VPS, proxy, domínio, banco, CI/CD, backups e monitoramento.
- [x] Registrar contratos e acessos sem expor segredos.
- [ ] Aprovar unidade faturável, preços, planos, repetição técnica, estorno e retenção.

## Fases seguintes

1. [x] Fundação: configuração, autenticação compartilhada, tenancy e auditoria.
2. [~] Consulta NCM: fonte oficial, vigência e limitações; tratamento IBS/CBS ainda depende de regra específica.
3. [~] Simulação: TaxEngine integrado para cenário de um item; cobertura de regimes ainda precisa de homologação fiscal.
4. [x] Portal: clientes, empresas, usuários e histórico isolado por empresa.
5. [x] Relatório: PDF explicativo vinculado à consulta, regeneração sem nova cobrança.
6. [x] Cobrança: ponte idempotente, política homologada e fechamento mensal automático configurado no dia 1º; ampliar para cadastros reais depende dos IDs de produção.
7. [~] Operação: deploy, readiness, health check, backup local, validação de restauração e monitoramento periódico prontos; monitoramento externo ainda não evidenciado.

## Critérios de segurança

- Não versionar segredos ou dados reais.
- Não modificar cobranças históricas.
- Não ativar fechamento automático antes de testar idempotência e fuso horário.
- Não tratar sugestão de NCM ou resultado simulado como classificação/parecer definitivo.
