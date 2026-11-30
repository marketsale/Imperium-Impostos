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
| Health/observabilidade | `impostos`: `/api/health`, `/api/ready`; timers locais de monitoramento no VPS | Readiness periódico ativo no journal; monitoramento externo ainda não evidenciado |
| Containerização | `docker-compose.yml`, `backend/Dockerfile`, healthchecks e usuário não-root | Reutilizável como padrão técnico; Compose aponta para ambiente local/teste |
| CI/CD | `.github/workflows/ci.yml` executa validação `node --check` em push/PR; publicação na VPS segue deploy controlado documentado | CI de validação ativo; não há deploy automático nem registry configurado |
| Backup/rollback | Backup diário do histórico em `/var/backups/imperium-impostos`, retenção local de 14 dias, validação de restauração em cópia temporária | Backup e validação executados na homologação; rollback de banco produtivo não foi ativado |
| Domínio/DNS/proxy/HTTPS | `impostos.imperiummarecontabil.com.br`, Nginx e certificado Let's Encrypt | HTTPS público ativo |
| VPS | `169.58.59.215`, `imperium-impostos` em `127.0.0.1:3002`, `imperium-cobrancas` em `127.0.0.1:3001`, TaxEngine homologação em `127.0.0.1:8001` | Deploy e health verificados sem interrupção da cobrança |

## Conclusão sobre a cobrança existente

O `Imperium-Boletos` é o sistema operacional que gera cobranças. O `Projeto-Imperium` fornece o TaxEngine oficial em homologação. O portal `impostos` reutiliza a autenticação do boleto, mantém tenancy por `companyId`, e usa o TaxEngine somente para cenários explicitamente suportados.

## Acessos/documentos ainda faltantes

1. Política comercial aprovada: unidade faturável, preços, planos/franquias, excedentes, estornos e retenção.
2. Cobertura homologada para Simples Nacional e demais regimes além do cenário regular integrado.
3. Monitoramento externo e destino remoto de backups, se exigidos pela operação.

## Próxima etapa segura

Enquanto esses pontos não forem aprovados, o sistema permanece publicado em modo seguro: consultas e simulações homologadas funcionam, cobranças idempotentes podem ser testadas, mas o fechamento automático continua desativado.
