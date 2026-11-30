# Mapeamento somente leitura — 2026-11-30

## Fontes consultadas

- Repositório `marketsale/Projeto-Imperium`, privado, branch padrão `develop`.
- Documentos `INFRA-001`, `INFRA-002`, `INFRA-013` e arquivos de configuração/modelos disponíveis no repositório.
- Repositório atual `marketsale/Imperium-Impostos`.

Nenhum segredo foi lido ou exibido. Nenhuma produção foi acessada ou alterada.

## Componentes identificados

| Área | Evidência | Situação para integração |
|---|---|---|
| Autenticação | `backend/app/models/usuario.py`; documentos de hardening citam JWT, access/refresh token, sessão e perfis | Existente no Projeto Imperium; contrato de endpoints e dependências ainda precisam ser confirmados antes de integrar |
| Cadastro de clientes/empresas | `backend/app/models/empresa.py`, `Pessoa`, `Filial`, vínculos `UsuarioEmpresa` | Existente, com isolamento por empresa/filial e CNPJ único |
| Contratos e cobrança comercial | `backend/app/models/contrato.py`, `contrato_service.py`; campos de honorários, vencimento e forma de cobrança; módulos `FIN-ARECEBER`/`FIN-COBR` aparecem como planejados | Há modelo de contrato e intenção de contas a receber, mas não foi encontrada evidência de serviço operacional de emissão, cobrança mensal ou API pronta para reutilizar |
| Banco | PostgreSQL via SQLAlchemy/Alembic; banco de teste `imperium_test`; `max_locks_per_transaction=256` | Configuração e gates documentados; banco produtivo, host, credenciais e estado real não estão acessíveis |
| Health/observabilidade | `/health`, `/live`, `/ready`, `/metrics`, logs JSON sanitizados documentados em `INFRA-001` | Contratos existem na aplicação/documentação; não há evidência de monitoramento externo ativo |
| Containerização | `docker-compose.yml`, `backend/Dockerfile`, healthchecks e usuário não-root | Reutilizável como padrão técnico; Compose aponta para ambiente local/teste |
| CI/CD | `INFRA-013` descreve pipeline local/simulado e afirma que não executa GitHub Actions, registry, cloud, deploy ou rollback reais | Não há pipeline produtivo confirmado |
| Backup/rollback | Runbook e scripts descritos em `INFRA-001`, com backup lógico restrito ao teste | Procedimento documentado, mas destino, agenda, retenção real e evidência de restauração produtiva faltam |
| Domínio/DNS/proxy/HTTPS | Nenhum domínio, DNS, proxy reverso ou certificado de servidor foi localizado nos arquivos consultados | Não identificado |
| VPS | Nenhum host, provider, serviço systemd, compose operacional, IP ou procedimento de acesso foi localizado | Não identificado |

## Conclusão sobre a cobrança existente

O Projeto Imperium é a base reutilizável mais provável para identidade, empresas, filial, contratos e PostgreSQL. Porém, a própria documentação classifica o financeiro/cobrança como futuro e o CI/CD como simulado. Não é seguro assumir que exista uma API de geração de cobrança ou uma tabela de contas a receber pronta para integração.

## Acessos/documentos ainda faltantes

1. Acesso somente leitura ao servidor/VPS ou inventário equivalente: provedor, host, serviços, containers, volumes, banco, firewall e logs.
2. Domínio/subdomínio autorizado, zona DNS, proxy reverso e mecanismo de certificados/renovação.
3. Procedimento real de deploy/rollback e identificação do pipeline/registry, se houver.
4. Contrato/API ou documentação do sistema de cobrança operacional, incluindo cadastro do cliente, criação de cobrança, itens, vencimento, status, idempotência e falhas.
5. Identificação do banco/ambiente produtivo e método de backup/restore, sem compartilhar senhas.
6. Contrato dos endpoints de autenticação e tenancy que o portal `impostos` poderá consumir.

## Próxima etapa segura

Com esses artefatos, elaborar o contrato de integração e o plano de deploy. Até lá, o desenvolvimento de `impostos` deve permanecer local/teste e não deve ativar fechamento mensal, apontar para produção ou alterar registros financeiros.
