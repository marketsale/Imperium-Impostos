# Roadmap de execução — impostos

## Fase 0 — Descoberta e decisões (iniciada)

- [x] Repositório privado criado e publicado em `marketsale/Imperium-Impostos`.
- [x] Estado inicial preservado em commit `0e989fb`.
- [x] Confirmar que o repositório não contém aplicação ou integração reutilizável.
- [ ] Inspecionar o sistema de cobrança existente.
- [ ] Inspecionar VPS, proxy, domínio, banco, CI/CD, backups e monitoramento.
- [ ] Registrar contratos e acessos sem expor segredos.
- [ ] Aprovar unidade faturável, preços, planos, repetição técnica, estorno e retenção.

## Fases seguintes

1. Fundação: configuração, banco, autenticação, tenancy e auditoria.
2. Consulta NCM: vigência, CST/cClassTrib, tratamento, fontes e limitações.
3. Simulação: regimes suportados, memória de cálculo, versões e cenários fora do escopo.
4. Portal: clientes, empresas, usuários, consumo e histórico.
5. Relatório: PDF explicativo vinculado à consulta, regeneração sem nova cobrança.
6. Cobrança: integração existente, unidade faturável e fechamento mensal idempotente.
7. Operação: observabilidade, backup, rollback, deploy controlado e health check.

## Critérios de segurança

- Não versionar segredos ou dados reais.
- Não modificar cobranças históricas.
- Não ativar fechamento automático antes de testar idempotência e fuso horário.
- Não tratar sugestão de NCM ou resultado simulado como classificação/parecer definitivo.
