# Teto do histórico de auditoria e fotos de merge (15/12/2026)

Decisões do Marcéllo (15/12, 14:43 ET):
- (2) "Aumentar o teto do histórico de auditoria."
- (3) "Sim, guardar todas as fotos de merge que ainda podem ser desfeitas, mesmo passando do teto."

## Onde fica o audit
crmRecordAuditLogs fica dentro do JSON do estado (crm_kv_store, chave crm_state_v1), que é lido e
regravado inteiro a cada save. Não há tabela própria.

Medição em produção, só leitura, 15/12/2026 ~14:50 ET:
- 4.497 registros de auditoria, 6,7 MB em texto JSON (~1,5 KB por registro; CREATE de script ~1,7 KB).
- Estado inteiro: ~25,3 MB em texto (4,7 MB armazenado/comprimido).
- Fotos de merge: 0 hoje. Estimativa ~3 KB por foto (3 cópias da empresa, média ~0,9 KB).

| Teto | Estado estimado (texto) | JSON.stringify do estado |
|---|---|---|
| atual (4.497) | 25,3 MB | ~150 ms |
| 10.000 | 33,9 MB | ~210 ms |
| 20.000 | 49,2 MB | ~280 ms |
| 50.000 | 93,5 MB | ~710 ms |

Teto escolhido: 20.000. 50.000 deixaria o estado perto de 94 MB, regravado a cada save, o que não é
aceitável. 20.000 dá folga de ~15.500 registros (cerca de 3 lotes do tamanho do de 15/12).

## O que mudou
- Teto 5.000 -> 20.000.
- O teto não apaga mais nada: acima dele o log continua crescendo. Antes os mais antigos eram cortados em silêncio.
- Aviso a partir de 80% (16.000) e no teto: console.warn('[crm-audit] ...') e campo capacity em
  GET /api/data-health/audit na consulta ampla (admin/escopo Todos/interno). O painel Data Health mostra
  um alerta quando o nível não é OK.
- Fotos de merge: acima de 2.000 só saem fotos já desfeitas (UNDONE), das mais antigas primeiro. Fotos
  ACTIVE ficam todas, mesmo acima de 2.000.

## Fase seguinte (não feita aqui)
Mover o histórico antigo para uma tabela própria de arquivo (crm_record_audit_log), com script próprio
que pode rodar de novo e backup antes, e leitura unindo estado + tabela. Não é pequeno: exige migração,
mudança da leitura (listCrmRecordAudit) e cuidado com saves concorrentes sem CAS. Fazer antes de o log
chegar a 16.000.
