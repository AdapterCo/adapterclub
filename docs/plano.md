# Plano de implementação

Fonte: seção 14 de [`instrucao.md`](../instrucao.md). Todas as fases são obrigatórias; a ordem não exclui nada. Uma fase só é concluída com lint, tipos, testes, build e E2E aprovados.

| Fase | Situação |
|---|---|
| 0. Fundação | Concluída |
| 1. Captação e carimbos | Concluída localmente, com homologação externa pendente |
| 2. Benefícios | Concluída localmente |
| 3. CRM e indicações | Concluída localmente |
| 4. Retenção | Concluída localmente, com homologação do WhatsApp pendente |
| 5. Carteiras | Concluída localmente, com homologação da Apple e do Google pendente |
| 6. Integrações e SaaS | Concluída localmente, com homologação de PDVs, lojas virtuais e cobrança pendente |
| 7. Preparação do lançamento | Em staging na VPS; aparelhos, revisões e produção dependem do proprietário |

> **Atualização de 01/01/2027:** os registros de cada fase contam o que valia na data deles. Depois disso, worker com Redis, Docker, CI, Firefox, WebKit, cópia e restauração passaram no GitHub, e o sistema roda na VPS em staging. Continuam sem teste: câmera, NFC, Safari e leitores de tela em aparelhos reais. O que falta está no [roteiro de lançamento](launch/README.md).

## Fases 0 e 1: registro de 27/12/2026

### Entregue

- Monorepo, validação de ambiente, schema, migrations, RLS, auditoria, outbox e worker.
- Conta do dono, cadastro da equipe, recuperação de senha, perfis, permissões e escopo por unidade.
- Empresa, unidades, marca com rascunho e publicação, logo, link permanente com QR em PNG e SVG e instrução de NFC.
- Recompensas e programas de carimbos com versões, prévia e resumo das regras.
- Página pública, login por código, cadastro com consentimentos separados, cartão, QR de identificação, histórico, preferências e pedidos de privacidade.
- Atendimento por código, telefone ou câmera; visita, resgate em duas etapas e ajuste com justificativa.
- Clientes, histórico e visão geral com período anterior.

### Migrations

- `20261227000001_init`: tabelas, tipos e índices.
- `20261227000002_integrity_rls`: RLS, triggers, índices parciais e papel `club_app`.

### Critérios de aceite

| Critério | Evidência |
|---|---|
| Empresa A não acessa a B, mesmo com IDs válidos | `isolation.test.ts` |
| Gerente não atua em outra unidade | `isolation.test.ts` |
| OTP vencido, força bruta, sessão revogada, CSRF | `auth.test.ts` |
| Cinco visitas geram uma recompensa; repetição não duplica | `stamps.test.ts`, E2E |
| Resgate concorrente confirma no máximo uma vez | `stamps.test.ts` |
| Ledger, saldo e progresso coincidem | `stamps.test.ts` |
| QR decodificado é igual à URL exibida | `establishment.test.ts` |
| Abrir o link não concede nada | E2E |
| Cadastro repetido mantém um vínculo | `establishment.test.ts`, E2E |
| WCAG A/AA automatizado e sem rolagem horizontal | E2E, nas telas principais em computador e celular |

### Resultado das verificações

- Lint, tipos e build: aprovados.
- Unidade e integração, com PostgreSQL real: 77 aprovados, 1 pulado (BullMQ com Redis real).
- E2E no Chromium: 9 de 9.
- `db:start`, `db:migrate`, `db:seed` e `dev`: executados. O worker não rodou, por falta de Redis.

### Não verificado

- Worker completo com Redis. As rotinas foram testadas direto no banco.
- Dockerfile, Compose, Nginx e CI.
- Leitura pela câmera e tag NFC em aparelhos reais.
- Safari e Firefox.
- Acessibilidade com leitor de tela.

### Pendências

- Envio real de e-mail por SMTP: falta homologar.
- Segundo fator e confirmação do e-mail do dono.
- Telas da administração da plataforma (fase 6). As APIs existentes não aparecem na navegação.
- Tela de auditoria: a API existe.
- O Prisma dispara um aviso de descontinuação do `pg` ao carregar relações dentro de transação. Sem efeito hoje; acompanhar antes de adotar `pg` 9.

### Riscos

| Risco | Tratamento |
|---|---|
| Custo e entrega do canal de OTP | Resolvido: a loja confirma o cliente (ADR 0010) |
| Termos e privacidade são modelos | Revisão jurídica antes de dados reais |
| Backup não ensaiado | Obrigatório antes de produção |
| Limites de tentativa por IP atrás de proxy | Conferir `TRUST_PROXY_HOPS` em staging |

## Fase 2: registro de 27/12/2026

### Entregue

- Programas de pontos e cashback com carência, validade, limites, arredondamento, dias multiplicados, unidades e acúmulo.
- Compra em duas etapas com cupom, cashback parcial e visita opcional; estorno total e parcial.
- Troca de pontos por recompensa com imagem, estoque, limite por cliente, validade e unidades.
- Cupons públicos e individuais, com limites, período, prévia, pausa e encerramento.
- Saldos, catálogo, cupons e extrato no cartão do cliente; ajuste manual de pontos e cashback.
- Relatório de benefícios com exposição promocional e conciliação; faturamento, compras e ticket médio na visão geral.
- Decisões na [ADR 0003](adr/0003-pontos-cashback-cupons.md).

### Migration

- `20261227000003_benefits`: lotes, alocações, compras, itens, estornos, campanhas, cupons e usos, com RLS e triggers. Só acrescenta estruturas. Sem divergência entre schema e banco local.

### Critérios de aceite

| Critério | Evidência |
|---|---|
| R$ 100,00 geram 100 pontos e R$ 5,00 | `benefits.test.ts`, E2E |
| Uso parcial, cancelamento, vencimento e estorno mantêm ledger e saldo iguais | `purchases.test.ts`, `exchange.test.ts` |
| Cupom de uso único não passa do limite com confirmações simultâneas | `coupons.test.ts` |
| Repetir a operação não duplica; conteúdo diferente dá 409 | `purchases.test.ts` |
| Benefício já usado vira débito, sem cobrança em dinheiro | `purchases.test.ts`, E2E |
| Divergência plantada aparece na conciliação | `purchases.test.ts` |
| Empresa A não usa compra, cupom ou saldo da B | testes de integração da fase |

### Resultado das verificações

- Lint, tipos e build: aprovados.
- Unidade e integração, com PostgreSQL real: 116 aprovados, 1 pulado (BullMQ com Redis real).
- E2E no Chromium: 14 de 14, com WCAG A/AA automatizado nas telas novas.
- Seed executada em banco vazio, sem erro.

### Pendências e limites

- As pendências das fases 0 e 1 continuam valendo, inclusive worker com Redis, Docker, CI, aparelhos reais, Safari e Firefox.
- O banco local criado na fase 1 não recebe os dados novos da seed.
- Estorno parcial é proporcional e não identifica o item devolvido.
- O sistema não cobra nem devolve dinheiro. A equipe usa o próprio meio de pagamento.
- As regras de cashback promocional precisam de revisão jurídica e contábil antes do piloto.

## Fase 3: registro de 27/12/2026

### Entregue

- Perfil do cliente em partes: dados, benefícios, atividades e preferências, com recência, frequência, valor gasto, origem, notas internas e histórico de consentimentos.
- Etiquetas manuais e automáticas; segmentos dinâmicos com condições combinadas, modelos e prévia; filtros na lista de clientes; cupom exclusivo por segmento.
- Indicações com regras versionadas, link do cliente, qualificação por visita ou compra, espera, limite mensal, detecção de autoindicação, correção, rejeição e reversão.
- Relatórios de desempenho com período anterior e unidades, retenção por mês de entrada, indicações e exportação em CSV.
- Pendências: pedidos de privacidade, com cópia e exclusão de dados, e alertas de atividade fora do comum.
- Decisões na [ADR 0004](adr/0004-crm-segmentos-indicacoes.md).

### Migration

- `20261227000004_crm_referrals`: etiquetas, notas, segmentos, indicações, exportações e alertas, com RLS e triggers. Telefone e pessoa do vínculo passam a aceitar vazio, para a exclusão de dados. Sem divergência entre schema e banco local.

### Critérios de aceite

| Critério | Evidência |
|---|---|
| Abrir o link ou se cadastrar não gera benefício; a primeira visita ou compra gera uma única vez | `referrals.test.ts`, E2E |
| Autoindicação, limite mensal, espera e estorno seguem as regras | `referrals.test.ts` |
| Segmentos, etiquetas e filtros trazem os clientes certos | `crm.test.ts`, E2E |
| Exclusão remove a identificação e preserva os valores | `crm.test.ts`, E2E |
| Empresa A não usa cliente, segmento ou indicação da B | testes de integração da fase |

### Resultado das verificações

- Lint, tipos e build: aprovados.
- Unidade e integração, com PostgreSQL real: 152 aprovados, 1 pulado (BullMQ com Redis real).
- E2E no Chromium: 20 de 20, com WCAG A/AA automatizado nas telas novas.
- Seed executada em banco vazio e repetida sem alterar nada.
- Correção: `pnpm typecheck` terminava com sucesso sem verificar nada. O script foi corrigido e testado com um erro proposital. O CI usa o mesmo comando.

### Pendências e limites

- As pendências das fases anteriores continuam valendo, inclusive worker com Redis, Docker, CI, aparelhos reais, Safari e Firefox.
- Importação de clientes por CSV, opcional na especificação, não foi feita. Falta decidir como tratar telefones não confirmados.
- A parte de campanhas do perfil e a atribuição de campanhas dependem da fase 4.
- Convidado cuja indicação não foi aceita não recebe aviso.
- Indicação revertida por estorno não volta a valer em outra compra.
- Segmentos e relatórios não foram medidos com bases grandes.
- O banco local já existente não recebe os exemplos novos da seed.

## Fase 4: registro de 27/12/2026

### Entregue

- Canal de WhatsApp com adaptador da Cloud API, simulador e webhooks assinados. **Não homologado**, com aviso fixo no painel.
- Modelos com variáveis, versões, envio para análise e situação informada pelo WhatsApp.
- Campanhas com público, prévia, aprovação, agendamento, pausa, cancelamento, repetição de falhas, cupom e motivo por cliente.
- Automações com nove gatilhos, condições, mensagem, benefício, etiqueta, limites, simulação e histórico. Incluem aniversário, inatividade e vencimento.
- Silêncio, limite semanal, ritmo de envio e avisos de resgate e estorno.
- Saída por SAIR, pelo WhatsApp ou pelo cartão; preferências e mensagens recebidas no cartão; mensagens no perfil do cliente.
- Relatório de campanhas e automações.
- O worker funciona sem Redis em desenvolvimento.
- Decisões na [ADR 0005](adr/0005-mensagens-campanhas-automacoes.md).

### Migration

- `20261227000005_retention`: conexões, regras de envio, modelos, campanhas, destinatários, automações, execuções, mensagens e eventos de webhook, com RLS e triggers. Sem divergência entre schema e banco local.

### Critérios de aceite

| Critério | Evidência |
|---|---|
| Quem não aceita ofertas não recebe, mesmo revogando depois do agendamento | `messaging.test.ts`, E2E |
| Reinício, repetição e dois envios ao mesmo tempo não duplicam nem furam o limite | `messaging.test.ts`, `automations.test.ts` |
| Webhook falso, repetido ou fora de ordem não altera o resultado | `messaging.test.ts` |
| Automação executa uma vez por acontecimento e não entra em laço | `automations.test.ts` |
| Aniversário e silêncio seguem o fuso da empresa | testes de unidade e integração |
| Campanha só sai aprovada, com público e texto à vista | E2E |
| Empresa A não usa modelo, campanha ou mensagem da B | testes de integração da fase |

### Resultado das verificações

- Lint, tipos e build: aprovados.
- Unidade e integração, com PostgreSQL real: 194 aprovados, 1 pulado (BullMQ com Redis real).
- E2E no Chromium: 26 de 26, com o worker em processo separado e WCAG A/AA automatizado nas telas novas.
- Seed executada em banco vazio e repetida sem alterar nada.

### Pendências e limites

- Nenhuma mensagem real foi enviada. Os passos estão em [integrações](integrations/README.md).
- O painel não inscreve o app da Meta na conta da empresa; é um passo manual da homologação.
- O aviso de privacidade precisa citar o envio de dados à Meta. Depende de revisão jurídica.
- O worker com Redis continua sem execução real, assim como Docker, CI, aparelhos reais, Safari e Firefox.
- Campanhas e automações não foram medidas com bases grandes.
- O banco local já existente não recebe os exemplos novos da seed.

## Fase 5: registro de 27/12/2026

### Entregue

- Passe da Apple assinado, com o serviço que o iPhone usa para registrar, atualizar e remover o cartão, e avisos pelo APNs.
- Cartão do Google criado e atualizado pela API oficial, com link de salvar assinado.
- Simuladores das duas carteiras e avisos na tela do cliente e no painel. **Nenhuma está homologada.**
- Atualização assíncrona após qualquer mudança de saldo, recompensa, vínculo, programa ou marca, com nova tentativa e conferência periódica.
- Desativação pelo cliente e invalidação automática por programa pausado, cadastro inativo, empresa suspensa ou exclusão de dados.
- QR do cartão da carteira para a equipe achar o cadastro, sem valer como autorização de resgate.
- Cartão web como alternativa permanente e situação das carteiras em Configurações.
- Decisões na [ADR 0006](adr/0006-carteiras.md).

### Migration

- `20261227000006_wallets`: cartões emitidos, aparelhos registrados e classes do Google, com RLS, um cartão ativo por carteira e gatilhos que marcam o cartão na mesma transação da mudança. Sem divergência entre schema e banco local.

### Critérios de aceite

| Critério | Evidência |
|---|---|
| Sem carteira configurada, o cartão web continua inteiro | `integration/wallets.test.ts` |
| Criação, atualização e revogação com simulador | `integration/wallets.test.ts`, E2E |
| Assinatura do passe aceita por uma ferramenta independente (OpenSSL) | `unit/wallets.test.ts` |
| Falha do provedor não desfaz a visita; nova tentativa e mudança durante o envio | `integration/wallets.test.ts` |
| O cartão não autoriza resgate nem leva nome ou telefone | `integration/wallets.test.ts` |
| Cartão de outra pessoa ou empresa não é acessível | `integration/wallets.test.ts` |
| Aparelho e conta reais | **Não verificado**: depende de contas, certificados e aparelhos |

### Resultado das verificações

- Lint, tipos e build: aprovados.
- Unidade e integração, com PostgreSQL real: 225 aprovados, 1 pulado (BullMQ com Redis real).
- E2E no Chromium: 30 de 30, com o worker em processo separado e WCAG A/AA automatizado nas telas novas.
- Seed executada em banco vazio e repetida sem alterar nada.

### Pendências e limites

- Nada foi enviado à Apple ou ao Google. Os passos estão em [integrações](integrations/README.md).
- Os botões usam texto próprio. Os selos oficiais são obrigatórios antes da divulgação.
- Cupons e catálogo de trocas não aparecem no cartão da carteira; estão no cartão web.
- Mudança que atinge a empresa inteira, como a marca, refaz todos os cartões. Não foi medida com bases grandes.
- O aviso de privacidade precisa citar as carteiras. Depende de revisão jurídica.
- O worker com Redis continua sem execução real, assim como Docker, CI, aparelhos reais, Safari e Firefox.

## Fase 6: registro de 27/12/2026

### Entregue

- Contrato de eventos v1 para API, PDV e loja virtual: vendas, cancelamentos, estornos, visitas e recompensas.
- Chaves por integração com permissões, unidades, validade, troca com convivência e revogação. Chave de teste e simulação pelo painel, sem efeito.
- Conciliação: eventos sem cliente ou fora de ordem ficam pendentes, com escolha do cliente, nova tentativa ou descarte.
- Webhooks de saída assinados, com novas tentativas, troca de segredo e reenvio.
- Planos com recursos e limites editáveis, aplicados no servidor; assinatura com avaliação, vencimento, tolerância e suspensão.
- Contrato de cobrança e simulador. **Nada é cobrado.**
- Administração da plataforma: empresas, planos, ajustes por empresa, filas, provedores, auditoria e consulta de suporte com motivo e prazo.
- Origem das vendas nos relatórios.
- Decisões na [ADR 0007](adr/0007-integracoes-saas.md).

### Migration

- `20261227000007_integrations_saas`: integrações, chaves, eventos, webhooks, planos, assinaturas, avisos de cobrança e acessos de suporte. Cria o plano "Acesso completo" e uma assinatura ativa para cada empresa existente. Sem divergência entre schema e banco local.

### Critérios de aceite

| Critério | Evidência |
|---|---|
| Evento repetido do PDV mantém um só resultado, também em paralelo | `integration/integrations.test.ts`, E2E |
| Estorno parcial ligado à venda não reverte em dobro | `integration/integrations.test.ts` |
| Aviso de cobrança inválido, vencido ou repetido é recusado | `integration/saas.test.ts` |
| Integração isolada por empresa, unidade e permissão | `integration/integrations.test.ts` |
| Recurso não contratado é bloqueado no servidor, sem apagar dados | `integration/saas.test.ts`, E2E |
| Webhook não alcança a rede interna | `unit/integrations.test.ts` |
| Operador sem permissão não chama a rota direto | `integration/integrations.test.ts`, `integration/saas.test.ts` |
| Suporte só consulta e fica na auditoria da empresa | `integration/saas.test.ts`, E2E |
| PDV, loja virtual e cobrança reais | **Não verificado**: depende de contratos e contas |

### Resultado das verificações

- Lint, tipos e build: aprovados.
- Unidade e integração, com PostgreSQL real: 254 aprovados, 1 pulado (BullMQ com Redis real).
- E2E no Chromium: 34 de 34, com WCAG A/AA automatizado nas telas novas.
- Seed executada em banco vazio e repetida sem alterar nada.

### Pendências e limites

- Adapter One fora do escopo, por decisão do proprietário em 27/12/2026. Prevalece sobre as menções à integração nas seções iniciais, 7, 14 e 17 da especificação.
- Nenhum PDV ou loja virtual foi homologado. Os passos estão em [integrações](integrations/README.md).
- Pontos, cashback e cupons não são consumidos pela API; só pelo painel.
- Planos, preços, limites, dias de avaliação e de tolerância dependem do proprietário. Até lá, todas as empresas têm acesso completo.
- A entrega de webhooks foi testada só com servidor local, sem um destino na internet.
- Administradores da plataforma ainda não têm segundo fator. Recomendado antes de produção.
- Importação de clientes por CSV continua fora, à espera de decisão sobre telefones não confirmados.
- O worker com Redis continua sem execução real, assim como Docker, CI, bases grandes, aparelhos reais, Safari e Firefox.

## Fase 7: registro de 27/12/2026

Concluído o que não depende de servidor, contas externas ou aparelhos. **O sistema ainda não pode ir para produção.** O caminho até lá está no [roteiro de lançamento](launch/README.md).

### Entregue

- Verificação em duas etapas, obrigatória para a administração em staging e produção.
- Tela de auditoria da empresa, rotinas do worker e mensagens simuladas na administração.
- Métricas, regras de alerta e saúde do worker.
- CSP completa no painel e no cartão, e limites de uso na busca e no resgate.
- Scripts de cópia cifrada e de ensaio de restauração, com conferência de isolamento, proteções e saldos.
- Teste de carga, `pnpm test:load`.
- Tarefas de CI para Firefox, WebKit, dependências, imagens e restauração.
- Roteiros de staging, aparelhos, produção, piloto e incidentes, e mapa de dados pessoais para a revisão jurídica.

### Migration

`20261227000008_launch`: `staff_mfa` e `worker_heartbeats`. Só acrescenta tabelas.

### Defeito encontrado e corrigido

Em tela estreita, as tabelas de relatórios e de clientes não rolavam pelo teclado.

### Verificações

| Verificação | Resultado |
|---|---|
| Lint, tipos, build e diferença entre schema e migrations | aprovados |
| Unidade e integração, com PostgreSQL real | 267 aprovados, 1 pulado por falta de Redis nesta máquina |
| Jornadas no Chromium | 40 de 40 |
| Jornada da fase 7 no Edge | 6 de 6 |
| Telas do painel em 320 px, com axe e CSP | sem violação |
| Carga: 20 mil clientes, 40 pessoas simultâneas | 176 requisições/s, p95 de 306 ms, nenhum erro do servidor, saldos conferidos |
| Relatórios e segmentos com 20 mil clientes | até 2 s |
| Cópia de um banco em uso, restaurada em outro servidor | aprovada |

A primeira execução da suíte teve duas falhas no teste de restauração, por estourar 30 s com outras verificações em paralelo. O limite dele passou a 120 s.

### CI, em 27/12/2026

As primeiras execuções acharam o que esta máquina não mostrava:

| Achado | Correção |
|---|---|
| Duas instâncias do worker podiam vencer a mesma recompensa e gerar dois eventos | Trava antes de atualizar, com teste que reproduz a disputa |
| Sem internet, clicar em um link trocava a tela pela página de erro do navegador | A tela continua aberta e os links esperam a rede |
| No WebKit, o download do cartão impedia a tela de se atualizar | A atualização vem antes do download |
| No Firefox, o Zod tentava usar `eval`, bloqueado pela CSP | Teste de `eval` desligado no navegador |
| Falhas conhecidas em `npm` e `pnpm` dentro das imagens, e em `effect` e `mysql2` | Ferramentas retiradas e dependências corrigidas |

Na [execução do commit `a3d4604`](https://github.com/AdapterCo/adapterclub/actions/runs/52156443840), passaram Firefox e WebKit (40 de 40 cada), imagens Docker, dados de exemplo, cópia, restauração e dependências. A disputa do worker foi corrigida depois dela, e a execução do commit `c12d40c` passou inteira.

### VPS com Traefik, em 27/12/2026

Por decisão do proprietário, o Club usa o Traefik existente e um só endereço, `club.adapterco.com.br`. Ver a [ADR 0009](adr/0009-traefik-dominio-unico.md). As jornadas do navegador passaram a usar um endereço único, com as mesmas rotas, e o CI ensaia o deploy ao lado de outro projeto.

### Instalação na VPS, em 27/12/2026

O proprietário instalou o commit `83b0dfc` em modo staging. Os seis containers subiram, o certificado saiu e as outras aplicações continuaram no mesmo estado.

### Confirmação na loja, em 27/12/2026

Por decisão do proprietário, o cliente entra sem código por mensagem e a equipe o confirma. Ver a [ADR 0010](adr/0010-confirmacao-na-loja.md). Migration `20261227000009_store_confirmation`; testes em `store-access.test.ts` e na jornada principal.

Os testes também mostraram que a atualização das carteiras comparava o relógio do banco com o do Node. Com milissegundos de diferença, um cartão podia esperar a passada seguinte. Agora usa só o do banco. Verificação local: lint, tipos, build, 283 testes (1 pulado por falta de Redis) e 42 jornadas no Chromium. Firefox, WebKit e o ensaio do deploy só rodam no CI.

### Serviços e itens no atendimento, em 27/12/2026

A pedido do proprietário, a equipe registra o que o cliente consumiu. Ver a [ADR 0011](adr/0011-servicos-e-itens.md). Migration `20261227000010_catalog_items`; testes em `catalog-items.test.ts`, `benefits.spec.ts` e `journey.spec.ts`. Verificação local: lint, tipos, build, 287 testes (1 pulado por falta de Redis), 44 jornadas no Chromium e dados de exemplo em banco vazio. Firefox, WebKit e o ensaio do deploy só rodam no CI.

### Equipe sem convite e e-mail por SMTP, em 27/12/2026

A pedido do proprietário, a equipe é cadastrada direto, e o e-mail só recupera senha. Ver a [ADR 0012](adr/0012-equipe-sem-convite.md). Sem migration. Dependência nova: `nodemailer` 10.6.7; a série 11 tinha poucos dias. Testes em `auth.test.ts`, `email.test.ts` (servidor SMTP falso, com STARTTLS) e na jornada principal. Verificação local: lint, tipos, build, 295 testes (1 pulado por falta de Redis), 44 jornadas no Chromium e dados de exemplo em banco vazio. Nenhum e-mail real foi enviado.

### Nova aparência, em 28/12/2026

A pedido do proprietário, as telas foram redesenhadas, sem mudar regras, API ou banco e sem dependência nova.

- **Cartão do cliente:** a cor da loja assina a faixa do topo, os botões e as marcações (`packages/ui/src/brand.tsx`). Cor clara demais para texto branco usa a tinta padrão; há teste de contraste em `brand.test.ts`. Recompensas e cupons viraram vales, e regras e privacidade ficaram em listas de abrir.
- **Painel:** menu claro e em grupos, que rola até a página atual. A visão geral abre com faturamento, visitas e clientes ativos; os demais números viraram lista.
- **Atendimento:** total e botões ficam à vista enquanto a janela rola. No celular, as janelas abrem na parte de baixo da tela.
- **Personalização:** a prévia usa a mesma peça da página de entrada.

Verificação local: lint, tipos, build, 297 testes (1 pulado por falta de Redis) e 44 jornadas no Chromium, com WCAG e largura de 320 px. Firefox, WebKit e o ensaio do deploy só rodam no CI.

### Identidade da Adapter, em 28/12/2026

O proprietário recusou a aparência anterior e aprovou a identidade do Adapter Cards, primeiro no Atendimento e no cartão do cliente e depois em todas as telas. Ela substitui o registro "Nova aparência", acima. Regras, API e banco não mudaram.

- **Tema:** cores, fontes e cantos ficam em `packages/ui/src/styles.css`. Saíram as fontes Bricolage Grotesque e Instrument Sans; entraram `@fontsource/barlow` e `@fontsource/barlow-condensed` 6.0.1 (OFL). Logo copiada do Adapter Cards.
- **Atendimento:** os itens são escolhidos na própria tela, com a conta ao lado. A janela ficou só para a conferência, que reserva cupom e cashback como antes.
- **Painel, acesso e administração:** seções separadas por linha, sem caixas. O Atendimento usa a largura toda.
- **Telas do cliente:** a cor da loja toma o topo do cartão e da página de entrada e cada bloco em "Meus cartões". A frase do cartão diz o que a pessoa já ganhou ou quanto falta.
- **Empresas novas:** começam com azul e amarelo da Adapter, no lugar do violeta. As existentes mantêm a cor salva.

O CI também mostrou um defeito antigo: dois cadastros quase simultâneos da mesma pessoa na equipe podiam ser aceitos, e o segundo regravava o perfil. O cadastro agora usa a trava da empresa, com teste em `auth.test.ts`.

Verificação local: lint, tipos, build, 298 testes (1 pulado por falta de Redis) e 44 jornadas no Chromium, com WCAG e larguras de 375 e 320 px. Firefox, WebKit e o ensaio do deploy só rodam no CI.

### Correções da auditoria, em 01/01/2027

| Problema | Correção |
|---|---|
| Trocar a senha não cancelava os outros links de recuperação | A troca invalida todos, com uma por vez na conta |
| Atendente podia passar o cartão de um cliente para o próprio celular sem alerta | Cada liberação abre um alerta em Pendências, com o cliente e quem liberou. Não bloqueia: a loja continua liberando na hora |
| Errar a senha de alguém trancava a conta | O limite de 10 vale por conta e rede; 100 por conta, somando todas. Um ataque de dez ou mais redes ainda pode trancar por até 15 minutos |
| Nome de cliente excluído ficava nas respostas guardadas para repetição | O nome é trocado na exclusão. O registro fica, para a chave repetida não refazer a operação |
| Estorno não devolvia o limite diário nem o intervalo | O que foi estornado deixa de contar, em carimbos, pontos e cashback. Cartão já completo continua contando |
| Um evento com erro no banco travava a fila de todas as empresas | Ponto de retorno por evento: só ele é reagendado |
| Identidades vazias de aparelho se acumulavam | Cadastro recusado não cria nenhuma. As que não têm cartão nem pedido aberto somem 30 dias depois de criadas |
| `/v1/docs` público em staging | Só existe em desenvolvimento e teste |
| Painel e cartão sem HSTS, e 404 em inglês | Cabeçalho igual ao da API e página própria em português |

Exclusões feitas antes desta versão não são refeitas: as respostas antigas somem sozinhas 30 dias depois da operação.

Verificação local: lint, tipos, build, 307 testes (1 pulado por falta de Redis) e as jornadas no Chromium. Testes novos em `refund-limits.test.ts` e `site.spec.ts` e nos arquivos de cada área. Firefox, WebKit e o ensaio do deploy só rodam no CI.

### Pendências da auditoria, em 01/01/2027

A pedido do proprietário, seis itens: confirmação do e-mail de quem cria a empresa, troca de senha estando logado, cancelamento de visita, duas etapas para proprietários, listas mais rápidas e rotinas que isolam erros. Ver a [ADR 0013](adr/0013-conta-e-cancelamento-de-visita.md). Migration `20261227000011_account_and_visit_cancel`, só com acréscimos.

- **Compras:** a lista de compras encerradas faz a mesma quantidade de consultas para qualquer tamanho. Compra ainda aberta calcula a previsão uma a uma.
- **"Meus cartões":** uma leitura a menos por clube, e três clubes por vez.
- **Ao atualizar a VPS:** proprietários sem duas etapas precisam ligá-las para abrir o painel.

Testes novos em `account.test.ts` e `visit-cancel.test.ts`, mais casos em `worker.test.ts`, `email.test.ts`, `journey.spec.ts` e `launch.spec.ts`. Verificação local: lint, tipos, build, 326 testes (1 pulado por falta de Redis) e 47 jornadas no Chromium. Firefox, WebKit e o ensaio do deploy só rodam no CI.

### Não executado

- NFC, câmera, Safari e leitores de tela em aparelhos reais.
- Staging, produção, provedores reais e teste de invasão por terceiros.
- Correção do aviso moderado em `cron-parser`, que depende do BullMQ.

## Decisões do proprietário

Logo definitiva, domínios, planos e preços, contas Apple e Google, WhatsApp, cobrança, textos legais e retenção. Conta do WhatsApp e textos de consentimento são necessários para homologar a fase 4.
