# Adapter Club — Documento mestre de desenvolvimento
**Versão:** 1.0 | **Idioma inicial:** português do Brasil (pt-BR) | **Produto:** Adapter Co.

## 1. Missão do Codex

Desenvolver o Adapter Club, uma plataforma SaaS de fidelização, retenção e relacionamento para estabelecimentos comerciais. Transformar visitas e compras em benefícios, estimular o retorno dos clientes e permitir que o comerciante acompanhe o resultado de suas campanhas.

Este documento é a especificação funcional e técnica inicial. Não reduzir o produto a um cartão de carimbos: todos os módulos descritos são parte do escopo do produto, implementados em fases com entregas verificáveis.

### Instruções de execução

- Antes de escrever código, inspecionar o repositório, documentação, configurações e convenções existentes. Se estiver vazio, utilizar a arquitetura proposta neste documento.
- Não substituir código funcional nem alterar serviços de terceiros sem necessidade. Manter um registro das decisões técnicas em `docs/adr/`.
- Criar um `AGENTS.md` com as regras essenciais deste documento e instruções de testes.
- Trabalhar em etapas pequenas, implementando frontend, backend, migrations, testes e documentação juntos. Não apresentar telas meramente ilustrativas como funcionalidades concluídas.
- Usar dados fictícios no desenvolvimento; jamais publicar credenciais, informações pessoais reais ou segredos.
- Caso uma integração externa ainda não tenha credenciais, implementar o contrato, adaptador, simulador de desenvolvimento e testes. Identificar a integração não homologada na documentação e interface administrativa pertinente.
- Resolver escolhas técnicas reversíveis autonomamente, mas não inventar novos produtos, módulos comerciais não previstos, hardware proprietário ou requisitos que alterem a experiência definida.
- Não fazer deploy em produção, migrações destrutivas, alterações DNS, compras ou criação de contas de terceiros sem autorização.
- Ao terminar cada fase, executar lint, checagem de tipos, testes, build e informar erros pendentes, limitações e passos de validação.
- Usar documentação oficial atualizada quando implementar SDKs/APIs de terceiros; não assumir versões, limites ou capacidades.

## 2. Escopo, posicionamento e premissas

**Nome definitivo:** Adapter Club.

**Proposta:** fidelização digital acessível, sem instalação obrigatória de aplicativo, para pequenos e grandes estabelecimentos.

O Adapter Club deve funcionar independentemente de PDV, e-commerce ou outro produto Adapter Co. Integração futura com Adapter One é prevista, não obrigatória para uso.

Público-alvo: barbearias, salões de beleza, estúdios de sobrancelhas, cafeterias, restaurantes, hamburguerias, lava-rápidos, pet shops e outros negócios com clientes recorrentes.

Experiências principais:

1. Painel do estabelecimento: configurar campanhas/regras, captar clientes, registrar compras/visitas, validar resgates e acompanhar resultados.
2. Área do cliente: cadastro rápido, carteira digital de benefícios, histórico, recompensas, indicação e cupons, acessível pelo navegador do celular.
3. Área operacional: atendimento rápido, identificação de cliente, registro de eventos e resgate.
4. Administração da plataforma: empresas, assinaturas, permissões, suporte, monitoramento e operação.

### Regra inegociável de QR Code e NFC

Cada estabelecimento terá um **mesmo link público permanente** de entrada, com identificação opaca e estável do estabelecimento:

`https://card.adapterco.com.br/c/{codigoPublico}`

O QR Code deve conter essa URL. Uma tag NFC convencional pode receber exatamente a mesma URL como registro NDEF URI, usando ferramenta de gravação externa. Aproximar um celular compatível e ler o QR Code são apenas formas alternativas de abrir a mesma página. O navegador deve permitir cadastro ou acesso ao cartão já existente.

- Gerar QR Code para download/impressão e permitir copiar a URL no painel.
- NFC não é outro produto, não tem domínio separado, não exige aplicativo próprio, chip específico, backend de tags, inventário, NFC de pagamento, gerenciamento ou gravação/bloqueio de tags dentro do sistema.
- Não usar Web NFC nem depender de leitura de UID, permissões NFC do navegador ou hardware conectado ao caixa.
- Não criar Adapter Tap nem qualquer produto físico adicional.
- Abrir o link não concede pontos, carimbos, cashback, recompensas ou comprovação de visita. A mesma página deve funcionar mesmo quando o NFC do aparelho estiver indisponível: basta abrir QR Code ou URL.
- Não prometer distinguir acesso NFC de QR quando ambos abrem exatamente o mesmo link. Medir acessos/cadastros pelo link, sem inferir a origem.
- Exibir uma instrução curta ao comerciante sobre gravar a URL na tag NFC e testar em celulares compatíveis, sem recomendar bloqueio irreversível.

## 3. Módulos obrigatórios

| Módulo | Escopo |
|---|---|
| Fidelidade | Cartões digitais de carimbos |
| Pontuação | Pontos por valor gasto |
| Cashback | Créditos para compras futuras |
| Recompensas | Produtos, descontos e serviços |
| Indicações | Benefícios por indicar amigos |
| QR Code e NFC | Captação e acesso ao cartão via mesma URL; identificação operacional e registro autorizado de visitas |
| WhatsApp | Campanhas e notificações |
| Wallet | Apple Wallet e Google Wallet |
| Cupons | Cupons promocionais personalizados |
| CRM | Histórico e perfil dos clientes |
| Automação | Recuperação de clientes inativos e gatilhos de retenção |
| Aniversários | Envio automático de benefícios |
| Segmentação | Classificação e seleção de clientes |
| Relatórios | Retenção, recorrência e desempenho |
| Multiunidades | Gerenciamento de filiais |
| Personalização | Logo, cores e identidade do estabelecimento |
| Integrações | PDV, e-commerce e APIs |

## 4. Arquitetura proposta

Usar monorepo TypeScript, Node.js em versão LTS suportada, gerenciador pnpm com lockfile e serviços independentes bem definidos. Começar com monólito modular no backend e worker separado, evitando microserviços prematuros.

| Camada | Tecnologia sugerida |
|---|---|
| Frontend | Next.js (App Router), TypeScript, responsivo, PWA para experiência do cliente |
| Backend | NestJS, API REST versionada, OpenAPI |
| Banco | PostgreSQL, Prisma ORM ou ORM existente no repositório |
| Cache e jobs | Redis + BullMQ |
| Worker | Processamento assíncrono, automações, integrações |
| Arquivos | Abstração de armazenamento; local para dev, objeto compatível com S3 para produção ou volume dedicado com backup |
| Autenticação | Sessões seguras ou access token curta duração + refresh rotativo; cookies HttpOnly quando aplicável |
| UI | Tailwind CSS, componentes acessíveis e design system próprio |
| Deploy | Docker Compose, Nginx existente, Cloudflare DNS/TLS, VPS Debian |
| Testes | Vitest/Jest, testes integração com banco real isolado, Playwright para E2E |
| CI | Pipeline automatizado de lint, typecheck, testes, build e verificação de migrations |

Escolhas de bibliotecas e versões são propostas técnicas iniciais, não dependências de marcas obrigatórias. Justificar mudanças necessárias no ADR.

### Estrutura sugerida

```text
adapter-club/
  AGENTS.md
  README.md
  instrucao.md # este documento
  apps/
    admin/       # painel comercial e operacional
    card/        # experiência pública e privada do cliente/PWA
    api/         # NestJS
    worker/      # processamento assíncrono
  packages/
    db/          # schema, migrations, seed
    contracts/   # schemas DTO, eventos, tipos gerados/compartilhados
    ui/          # design system
    config/      # configuração e validações comuns
  infra/
    docker/
    nginx/       # configuração proposta do Adapter Club; nunca sobrescrever gateway compartilhado
    scripts/
  docs/
    adr/
    api/
    operations/
    integrations/
    security/
  tests/
  docker-compose.yml
  docker-compose.prod.yml
  .env.example
  pnpm-workspace.yaml
```

### Domínios propostos (a confirmar antes de produção)

| Domínio | Serviço |
|---|---|
| club.adapterco.com.br | Painel comercial, operacional e administração da plataforma |
| card.adapterco.com.br | Cadastro e carteira do cliente |
| api.club.adapterco.com.br | API |

Rotas administrativas da plataforma devem ter autorização e auditoria próprias, separadas das rotas das empresas. Em desenvolvimento usar localhost e configuração por ambiente. Não provisionar DNS automaticamente.

### Diagrama de arquitetura

```mermaid
flowchart LR
  Q[QR Code] --> C[Mesma URL pública]
  N[Tag NFC com a mesma URL] --> C
  C --> P[Portal do cliente]
  E[Painel do estabelecimento] --> A[API Adapter Club]
  P --> A
  I[PDV e e-commerce] --> A
  A --> D[(PostgreSQL)]
  A --> R[(Redis)]
  R --> W[Worker]
  W --> D
  W --> M[WhatsApp]
  W --> L[Apple Wallet e Google Wallet]
```

## 5. SaaS multiempresa, filiais e permissões

- Cada estabelecimento é um tenant isolado. Um tenant pode ter uma ou mais unidades. Clientes podem participar de vários estabelecimentos, mas saldos, histórico, campanhas e permissões não são compartilhados entre tenants.
- A identidade do cliente pode ser global para autenticação, mas cada vínculo de fidelidade e perfil comercial é específico do tenant. Não revelar a um estabelecimento se um telefone está cadastrado em outro.
- O proprietário cria empresa, unidade inicial, identidade visual e primeiro programa; pode convidar colaboradores.
- Unidade é um identificador operacional obrigatório quando houver registro presencial. O tenant define onde benefícios acumulam e podem ser resgatados: todas as unidades ou unidades elegíveis.
- Usar RBAC granular e escopo por tenant e unidade. Sempre derivar o tenant do contexto autenticado ou de recurso público validado, nunca confiar em IDs enviados pelo frontend.

| Perfil | Permissões mínimas |
|---|---|
| Administrador da plataforma | Gerenciar tenants, planos, status, auditoria e suporte; acesso excepcional a dados com finalidade e registro |
| Proprietário | Configuração e gestão completa do próprio tenant |
| Gerente | Unidades autorizadas, clientes, campanhas e relatórios mediante permissões |
| Atendente | Identificação, registro de visitas/compras, consulta de benefícios e resgate autorizado |
| Marketing | Segmentos, campanhas e automações com consentimento |
| Financeiro/analista | Relatórios e conciliação; sem mutação de saldos por padrão |
| Cliente | Apenas seus vínculos, cartões, histórico, cupons e preferências |

Permissões nomeadas: `tenant.manage`, `unit.manage`, `members.manage`, `customer.read`, `customer.manage`, `loyalty.issue`, `loyalty.adjust`, `reward.redeem`, `campaign.manage`, `report.read`, `billing.manage`, `integration.manage`, `audit.read`. Validar também o escopo da unidade.

## 6. Fluxos e regras de negócio

### 6.1 Onboarding do estabelecimento
1. Cadastro, autenticação e criação do tenant.
2. Informar nome comercial, segmento, fuso horário, primeira unidade e dados de contato mínimos.
3. Personalizar logo, cores e textos, respeitando contraste e limites.
4. Criar primeiro programa, configurar recompensa e regras.
5. Pré-visualizar termos, cartão e página do cliente antes de publicar.
6. Publicar e disponibilizar URL e QR Code. Fornecer instrução NFC.
7. Registrar primeiro cliente e testar operação.

Estados do tenant: trial (se habilitado), ativo, suspenso, encerrado. Estados de publicação independentes: rascunho, publicado, pausado. Suspensão não pode apagar histórico ou permitir novas operações indevidas; política de acesso de leitura e exportação deve ser definida no billing.

### 6.2 Onboarding e identificação do cliente

- Acessar URL pública por QR/NFC/link. Mostrar identidade, programa ativo, recompensa, condições resumidas, política de privacidade e botão de entrar/cadastrar.
- Cadastro rápido por nome e telefone (normalizado, E.164; suportar DDI, padrão BR). Confirmar posse do identificador mediante OTP/canal configurado antes de permitir acesso aos dados privados ou saldos. E-mail opcional; nascimento opcional para campanha específica.
- Separar autenticação/termos de consentimento de marketing. Não condicionar fidelidade à aceitação de publicidade.
- Se já vinculado ao tenant, autenticar e direcionar ao cartão, sem criar duplicidade. Se já tem conta em outro tenant, criar vínculo local mediante confirmação adequada.
- Cliente autenticado pode apresentar código/QR de identificação do cartão, sem dados pessoais explícitos, com token curto ou rotativo; atendente autenticado também pode buscar por telefone com retorno mínimo, sem permitir enumeração pública.
- Identificação não é autorização para gastar benefícios. Registrar compra, visita ou resgate apenas com operador ou integração autorizada. Usar confirmação adicional para resgates conforme risco e regra.
- Área do cliente com logout, recuperação de acesso, preferências de comunicação, histórico e solicitações de privacidade.

### 6.3 Fidelidade por carimbos

- Programa parametrizável: quantidade de carimbos necessária, critério de emissão, unidades elegíveis, recompensa, validade, período de repetição, limite de carimbos por evento e regras de elegibilidade.
- Exemplo: cinco cortes confirmados = um corte gratuito.
- Registro de visita por atendente autenticado ou evento de compra elegível. Distinguir visita, compra e carimbo. Evitar lançar carimbos duplicados por cliques/retries.
- Ao atingir a meta, emitir direito de recompensa associado a um ciclo, sem perdê-lo quando iniciar novo ciclo.
- Controle de excedentes, ciclos repetíveis e validade explícitos. Não mudar benefícios já conquistados retroativamente; versionar regras.
- Ajustes manuais somente com permissão, justificativa e auditoria; usar eventos compensatórios.

### 6.4 Pontuação

- Cada programa pode definir pontos por valor gasto, por exemplo 1 ponto a cada R$ 1,00 elegível, multiplicadores e limites.
- Definir base de cálculo (valor elegível pago após descontos e excluindo itens definidos), regra de arredondamento, validade dos lotes e mínimo de resgate.
- Utilizar valores monetários em centavos BRL e pontos em inteiros; sem ponto flutuante para créditos monetários. Taxas podem usar basis points/decimal exato.
- Pontos podem ser trocados por recompensas específicas. Não são dinheiro sacável.
- Múltiplos programas podem coexistir; acúmulo simultâneo e combinação de vantagens devem ser explicitamente configuráveis, evitando emissão duplicada por padrão.

### 6.5 Cashback

- Crédito promocional interno ao estabelecimento para compra futura, não transferência bancária, saque ou custódia de dinheiro. Não implementar carteira financeira regulada nem pagamento Pix de cashback nesta versão.
- Configurar percentual ou valor fixo, mínimo de compra, teto, validade, unidades, produtos elegíveis e regras de combinação/desconto.
- Exemplo: compra elegível R$ 100,00 com 5% gera R$ 5,00 no saldo promocional.
- Crédito confirmado apenas após compra aprovada; permitir pendência por política de devolução. Não acumular automaticamente sobre valor pago com o próprio cashback salvo configuração explícita.
- Resgate parcial ou total até saldo disponível e valor elegível da compra. Reservar crédito durante checkout e confirmar consumo no fechamento; liberar quando cancelado/expirado.
- Consumir lotes com vencimento mais próximo primeiro, registrar origem e reversão. Conciliar soma dos lotes com ledger.
- Em devoluções, reverter benefício da compra original; se já utilizado, registrar ajuste/débito pendente e bloquear concessões/resgates conforme política transparente, nunca cobrar automaticamente dinheiro do consumidor.

### 6.6 Recompensas

- Catálogo: produto, serviço, desconto fixo/percentual ou benefício configurado; imagem opcional, condições, estoque/limite (se aplicável), validade, elegibilidade e unidades.
- Recompensa pode ser conquistada por carimbos, comprada com pontos ou concedida em campanha/indicação, conforme regras.
- Diferenciar definição da recompensa, direito concedido ao cliente e registro de resgate.
- Estados do direito: disponível, reservado, resgatado, expirado, cancelado. Transições válidas; não permitir uso duplo.
- Reserva expira e libera saldo/estoque; resgate transacional e auditado, com código de uso único ou confirmação no atendimento.
- Limites concorrentes e por cliente devem ser garantidos no banco, não apenas no frontend.

### 6.7 Indicações

- Gerar link/código de indicação próprio por vínculo do cliente, restrito ao tenant; exibir termos e benefício.
- Convidado abre página de entrada do mesmo estabelecimento com código de referência. A indicação se vincula no cadastro conforme janela configurada.
- Qualificação configurável: por padrão, primeira compra/visita elegível confirmada, não mero clique ou cadastro.
- Configurar benefício para indicador e/ou indicado (pontos, carimbos, cupom, recompensa ou cashback promocional).
- Prevenir autoindicação, duplicidade de indicado, fraude e criação repetida de contas. Uma conversão paga uma única vez; vínculo imutável após qualificação, salvo correção auditada.
- Estados: capturada, associada, pendente, qualificada, recompensada, rejeitada, revertida.
- Relatório de indicações, conversão e custo dos benefícios.

### 6.8 Cupons

- Código individual de uso único ou campanha com código público e limites. Validação sempre no servidor.
- Tipos: desconto fixo, percentual, produto/serviço ou oferta definida; regras por cliente, segmento, unidade, datas, mínimo de compra, estoque ou usos globais/individuais.
- Definir compatibilidade com pontos/cashback/outros cupons e ordem de aplicação.
- Distribuição pelo portal, WhatsApp, automações e aniversário, respeitando consentimento.
- Cupom criado em rascunho, ativo, pausado, expirado ou encerrado. Resgate via reserva e confirmação; cancelamento libera reserva quando apropriado.
- Guardar desconto efetivo, origem, regra vigente e vínculo com transação. Não permitir ultrapassar valor elegível de compra.

### 6.9 CRM

- Lista paginada, busca e filtros por cliente, unidade, status, última visita/compra, saldo, tags e consentimento; mascarar dados conforme função.
- Perfil do cliente: dados de contato permitidos, cadastro, último atendimento, histórico de compras e benefícios, resgates, cupons, indicações, atribuições, notas e preferências.
- Métricas RFM (recência, frequência, valor monetário), ticket médio e visitas. Separar compra de visita sem valor.
- Tags manuais e automáticas; opt-out, inativação, exportação autorizada e procedimento de anonimização/exclusão.
- Importação CSV opcional na fase CRM: validação, deduplicação, preview, identificação de erros por linha. Não presumir consentimento de marketing ao importar contatos.
- Notas internas restritas, sem dados sensíveis desnecessários.

### 6.10 Segmentação

- Segmentos salvos, dinâmicos, com condições AND/OR tipadas e combináveis: recência, frequência, total gasto, ticket médio, unidade, tags, idade do vínculo, status, aniversário (quando fornecido), proximidade de recompensa, saldo elegível e consentimento.
- Mostrar contagem estimada e preview sem exportar dados involuntariamente.
- Não permitir SQL arbitrário. Validar operador/campo/tipo e aplicar escopo tenant.
- Segmentos recalculados no envio/execução da automação; congelar destinatários de uma execução para auditoria, revalidar opt-out imediatamente antes do envio.
- Critérios iniciais configuráveis: novo, recorrente, em risco, inativo, VIP. Não estabelecer dias fixos universais; o comerciante configura conforme seu negócio.

### 6.11 WhatsApp, campanhas e notificações

- Integrar por adaptador oficial da WhatsApp Business Platform/Cloud API, preferencialmente credenciais/identidade por empresa conforme modalidade aprovada. Não automatizar WhatsApp Web pessoal, nem enviar spam.
- Verificar documentação vigente e configurar onboarding, permissões, números, templates, categorias, webhooks autenticados e custos da conta. Integração real depende de credenciais e homologação.
- Campanha manual ou agendada: objetivo, segmento, template, variáveis permitidas, unidade, horário, limite de envio e preview.
- Separar notificações operacionais (ex.: confirmação de resgate) de marketing (ofertas, retorno, aniversário). Implementar consentimento e descadastro/revogação para marketing.
- Não enviar mensagens reais em dev/test. Adaptador fake grava resultados e permite testes de sucesso, rejeição, temporário e status.
- Usar fila com rate limit por tenant/canal, retries limitados com backoff, idempotência, dead-letter e cancelamento de jobs pendentes.
- Estados: rascunho, agendada, executando, concluída, pausada, cancelada, falha; destinatários: pendente, enviado, entregue, lido quando disponível, falhou, suprimido.
- Webhooks autenticados, deduplicados, tolerantes a ordem de entrega. Não prometer entrega/leitura universal.
- Área de preferências e histórico de comunicação. Aplicar horários silenciosos e timezone da empresa.
- Registrar logs de envio sem vazar conteúdo sensível; não armazenar payload completo desnecessariamente.

### 6.12 Automações de retenção

- Motor de regras determinístico (não exige IA): trigger, condições, ações, cooldown, janela, limite e status.
- Gatilhos iniciais: novo cadastro, compra/visita registrada, cliente inativo por X dias, próximo da recompensa, conquista de recompensa, benefício próximo do vencimento, volta após inatividade, indicação qualificada, aniversário.
- Ações: notificar, conceder cupom/benefício autorizado e adicionar tag.
- Regra de inatividade: contar a partir da última visita/compra elegível definida; não repetir diariamente para a mesma pessoa. Reset/rearme somente após condição documentada.
- Aniversários: data opcional, envio em data/horário local, uma vez por ano e tenant; tratar 29/02 explicitamente e permitir configurar antecedência.
- Job scheduler deve usar locks, chaves de execução idempotentes, estado durável e reprocessamento seguro após indisponibilidade.
- Prévia e execução de teste sem envio real, histórico de execuções, falhas e pausa; impedir loops de concessões que se autoacionam.
- Aplicar consentimento, opt-out e regras de comunicação na hora da execução.

### 6.13 Apple Wallet e Google Wallet

- Após autenticação, oferecer botão de adicionar cartão às carteiras quando integração estiver configurada e dispositivo compatível; alternativa permanente: cartão web.
- Apple Wallet: gerar passe de fidelidade assinado (identificadores/certificado da conta Apple, credenciais e chave protegidas), implementar atualização de passes e revogação conforme APIs oficiais pertinentes.
- Google Wallet: emitir objeto de fidelidade a partir de classe identificada, integração oficial e ação de salvar na carteira com credenciais aprovadas.
- O cartão pode apresentar nome/identificador do programa, marca, progresso, saldo ou informação resumida, QR de identificação adequado e condições. Evitar expor dados desnecessários em passe compartilhável.
- Atualizar passe de forma assíncrona após mudanças de saldo/estado, com retry e conciliação; backend é fonte de verdade. Conteúdo de passe pode estar desatualizado.
- Revogar/inativar acesso conforme vínculo e programa. O passe não autoriza transações sozinho. Não implementar NFC contactless no Wallet: NFC aqui é somente a URL pública.
- Não inventar integração exitosa sem certificados, issuer/contas e testes em dispositivos compatíveis. Verificar requisitos oficiais vigentes para publicação, aprovação e assinatura.

### 6.14 Personalização e multiunidades

- Logo, cor primária/secundária, nome, descrição curta, termos, imagem opcional e mensagem da marca.
- Upload com validação de MIME real, tamanho, dimensões, sanitização quando aplicável, nomes aleatórios e acesso controlado. Não aceitar HTML/script arbitrário.
- Prévia do cartão e contraste acessível. Publicação de configuração versionada.
- Unidades têm nome, endereço opcional, status, operadores, regras de elegibilidade e dados de contato.
- Cada operação registra unidade de origem, quando aplicável. Suportar relatórios consolidado e por unidade; transferências/configurações não alteram operações históricas.
- O link de captação permanece referente ao estabelecimento; não criar tags NFC gerenciáveis nem exigir URL por unidade.

### 6.15 Relatórios

Definir períodos com timezone local e datas de início/fim claras. Comparar intervalos equivalentes, informar denominadores, zeros e exclusões. Filtrar por tenant, unidade, programa, período e campanha conforme aplicável.

- Novos clientes/vínculos e conversão do link público: cadastros originados da página / sessões de captação medidas (aproximado, sem atribuir NFC vs QR).
- Clientes ativos: clientes distintos com atividade elegível no intervalo.
- Recorrência: clientes com 2+ visitas/compras elegíveis no período / clientes com 1+ no mesmo período.
- Retenção: parcela de uma coorte com atividade em janela subsequente definida; explicitar coorte e janela.
- Frequência média, recência, ticket médio, receita registrada e total de compras líquidas de estornos.
- Carimbos/pontos emitidos, expirados, revertidos, saldo; recompensas conquistadas, resgatadas e taxa de resgate (denominador definido).
- Cashback emitido, disponível, reservado, utilizado, expirado e revertido; exposição promocional em centavos.
- Cupons emitidos e resgatados, conversões de indicação.
- Campanhas: destinatários elegíveis, enviados, entregues e lidos quando informados, erros, opt-outs, uso de benefício e atribuição por janela documentada; distinguir correlação de incremento causal.
- Comparar tendência e unidades, exportar CSV em job autenticado (limite de dados, link expirável).
- Não inventar vendas quando o comerciante registra apenas visitas; mostrar ausência de dados monetários.

## 7. Integrações (PDV, e-commerce e API)

- API REST versionada em /v1 com OpenAPI, autenticação para integrações por credencial por tenant, escopos, rotação/revogação e quotas; armazenar hash de API key quando possível.
- Integrações são opcionais. Permitir operação manual independente.
- Criar contratos seguidos por adaptadores específicos, priorizando Adapter One para homologação futura, sem alterar seu código ou dependências existentes neste projeto.
- Eventos normalizados: `purchase.confirmed`, `purchase.cancelled`, `purchase.refunded`, `visit.confirmed`, `reward.reserved`, `reward.redeemed`, `reward.cancelled`.
- Campos: ID externo imutável e fonte, tipo, tenant/unidade autorizados, identificador de cliente autorizado, valor em centavos, moeda, itens elegíveis (opcional), instante ISO 8601, versão do contrato.
- Receber venda aprovada, vincular cliente conhecido, calcular benefícios, guardar referência externa e retornar resultado idempotente. Cancelamento/estorno referencia evento original, permite valor parcial e gera reversões proporcionais/definidas pelo programa.
- Não criar cadastro ou conceder benefícios em duplicidade. Evento sem identificação suficiente fica pendente para conciliação ou rejeitado com razão legível.
- Webhooks de saída opcionais para eventos relevantes com HMAC, timestamp, versão, ID e retries. Webhooks de entrada verificam assinatura e tolerância de timestamp conforme fornecedor; prevenir replay.
- Expor documentação e playground local/mock; permitir ver status, últimos erros, reprocessamento controlado e teste sem efeitos reais.
- Não armazenar/processar dados completos de cartão, CVV, credenciais de pagamento ou dados PCI. Adapter Club recebe apenas metadados necessários de transações confirmadas.

## 8. Modelo de dados inicial

Modelar entidades com UUID/ULID, timestamps UTC, FKs, índices e constraints. Usar timestamps timezone-aware no PostgreSQL. Nomes abaixo são referência; alinhar ao padrão do ORM. Campos financeiros em BIGINT ou DECIMAL exato, com serialização segura em JSON; evitar conversões imprecisas. IDs públicos opacos separados de IDs internos.

| Entidade | Campos e relações fundamentais |
|---|---|
| tenants | id, public_code único, name, segment, timezone, status, created_at |
| tenant_branding | tenant_id, version, logo_ref, cores, textos, published_at |
| units | id, tenant_id, name, address, timezone opcional, status |
| staff_users | id, login, password_hash quando aplicável, status |
| memberships | staff_id, tenant_id, role, status |
| membership_units / permissions | associação de unidades e grants |
| customers | id, identidade de autenticação verificada, status |
| customer_contacts | customer_id, canal, contato normalizado, verified_at; acesso restrito |
| tenant_customers | id, tenant_id, customer_id, nome local, data nascimento opcional, status, joined_at, última atividade |
| consents | tenant_customer_id, finalidade, canal, versão do aviso, granted_at, revoked_at, origem |
| customer_tags / tag_assignments | tenant_id, nome, vínculo cliente |
| customer_notes | tenant_id, customer_id local, autor, conteúdo, timestamps |
| programs | id, tenant_id, tipo (stamp/points/cashback), nome, status, versão vigente |
| program_versions | program_id, version, regras tipadas validadas, published_at |
| program_units | programa, unidade, permissões de acúmulo/resgate |
| loyalty_accounts | id, tenant_id, program_id, tenant_customer_id, projection_version |
| stamp_cycles | account_id, rule_version, progress, target, estado, reward_grant_id |
| benefit_ledger | tenant_id, account_id, unit_id, tipo, quantidade assinada, evento_origem, rule_version, idempotency_key, ator, created_at |
| benefit_lots | ledger_entry_id, granted_amount, remaining, reserved, expires_at |
| benefit_allocations | ledger_entry_id, lot_id, amount, tipo de consumo/reserva/reversão |
| purchases | tenant_id, unit_id, cliente, source, external_id, gross/eligible/net_cents, status, timestamps |
| purchase_items | purchase_id, referência de produto, quantidade, valor, elegibilidade |
| refunds | purchase_id, external_id, amount_cents, status, motivo |
| visits | tenant_id, unit_id, cliente, source, external_id, purchase_id opcional, occurred_at |
| rewards | tenant_id, programa opcional, tipo, custo, estoque, regras, versão, status |
| reward_grants | reward_id, cliente, source_event_id, regra, expires_at, status |
| redemptions | cliente, unidade, grant/reward/coupon, reserva, código hash, status, operador, purchase_id opcional |
| coupon_campaigns | tenant_id, configurações versionadas, vigência, status |
| coupons | campaign_id, code_hash ou lookup seguro, destinatário opcional, status, limites e validade |
| coupon_usages | coupon_id, cliente, redemption_id/purchase_id, status, valor desconto |
| referrals | tenant_id, indicador, indicado, code, status, qualifying_event_id, timestamps |
| referral_rewards | referral_id, benefício, beneficiário, ledger/grant |
| segments | tenant_id, nome, expressão tipada, status |
| automation_rules | tenant_id, trigger, conditions, actions, cooldown, timezone, status, version |
| automation_runs | rule_id, cliente, trigger_event, execution_key, status, timestamps, erro seguro |
| message_templates | tenant_id, provider_ref, categoria, versão, status |
| campaigns | tenant_id, template_id, segment_id, schedule_at, status, configurações |
| campaign_recipients | campaign_id, cliente, execução, status, idempotency_key |
| messages | tenant_id, recipient_id, channel, provider_id, status, timestamps, erro seguro |
| wallet_passes | tenant_id, cliente, program_id, provider, provider_ref, status, versão, updated_at |
| integrations | tenant_id, tipo, status, configuração não sensível, referência a segredo |
| integration_credentials | integration_id, hash/referência a segredo, scopes, expires_at, revoked_at |
| integration_events | tenant_id, integration_id, event_id, type, payload mínimo, status, timestamps |
| webhook_deliveries | event_id, endpoint, attempt, status, próxima tentativa |
| capture_sessions | tenant_id, session_id pseudônimo, timestamps, conversão opcional, retenção curta |
| plans | id, nome, entitlements, limites, status |
| subscriptions | tenant_id, plan_id, status, provider_ref opcional, período |
| audit_logs | tenant_id opcional, ator, ação, recurso, correlator, campos mínimos antes/depois |
| outbox_events | tenant_id, event_id, tipo, payload mínimo, status, attempts |
| idempotency_records | tenant_id, namespace, key, request_hash, resultado/referência, status |
| privacy_requests | tenant_id/cliente, tipo, status, timestamps e trilha |
| auth_sessions / otp_challenges | sujeito, finalidade, hash do token, validade, tentativas, revogação |

### Invariantes e constraints

- Toda entidade comercial pertence a um tenant explicitamente ou por vínculo verificável. Preferir FK composta com tenant_id em referências críticas para impedir vinculação cruzada.
- UNIQUE por tenant + identidade do cliente, tenant + programa + cliente, integração + ID externo, reserva/redenção de uso único e chave de execução de automação. As constraints reais devem contemplar o namespace correto de cada evento.
- Não reutilizar telefone sem procedimento de verificação e recuperação. Nunca unir clientes de tenants diferentes por heurística.
- Ledger de benefícios append-only. Não deletar ou editar lançamentos para corrigir saldo: gerar contraposição ligada à origem. Projeção e ledger devem ser reconciliáveis.
- Emissão, consumo, reserva, concessão de prêmio e criação de outbox devem ocorrer na mesma transação. Utilizar lock de conta, concorrência otimista ou mecanismo equivalente validado; impedir saldo disponível negativo causado por corrida e duplo resgate.
- Não permitir consumir lote vencido mesmo que job de expiração esteja atrasado. Expiração é idempotente. Cancelamento e estorno preservam histórico.
- Atualização de configuração nunca altera retroativamente os eventos versionados.
- Dinheiro, pontos e carimbos são dimensões distintas. Não misturar saldos de programas, unidades não elegíveis ou tenants.
- Não depender de cache como fonte de verdade dos saldos.
- Índices por tenant e filtros mais usados: cliente/status/data, programa/cliente, evento externo, status/execute_at. Medir consultas e evitar N+1.

## 9. Contrato API inicial

Prefixo /v1. Rotas ilustrativas abaixo agrupadas por contexto. IDs públicos e privados distintos; implementar DTOs validados e documentação OpenAPI para cada rota. Não retornar recursos de outro tenant; política consistente de 404/403 que não permita enumeração.

| Método e rota | Finalidade |
|---|---|
| POST /auth/staff/login, /refresh, /logout | Sessão do operador |
| POST /auth/customer/otp/request, /verify | Autenticação do cliente com rate limit |
| GET /public/establishments/:code | Marca, programa publicado e página de entrada (sem PII) |
| POST /public/establishments/:code/join | Vínculo de fidelidade após autenticação |
| GET /me/cards | Cartões próprios |
| GET /me/cards/:id | Benefícios, progresso e recompensas próprias |
| GET /me/cards/:id/history | Histórico paginado |
| GET /me/cards/:id/identification | QR/código de identificação limitado |
| GET/PATCH /me/preferences | Comunicação e preferências |
| POST /me/privacy-requests | Solicitação de acesso/exclusão |
| GET/POST /tenants | Lista autorizada / criação |
| GET/PATCH /tenant | Configuração do tenant ativo |
| GET/POST/PATCH /tenant/units | Unidades |
| GET/POST/PATCH /tenant/members | Colaboradores e permissões |
| GET/PATCH /tenant/branding | Personalização |
| POST /tenant/branding/publish | Publicação |
| GET /tenant/capture-link | URL permanente e dados para QR |
| GET/POST/PATCH /tenant/programs | Programas e regras em rascunho |
| POST /tenant/programs/:id/publish | Publicação de versão |
| GET /tenant/customers | CRM e filtros autorizados |
| GET/PATCH /tenant/customers/:id | Perfil local |
| POST /tenant/customers/identify | Buscar cliente por código ou telefone |
| POST /tenant/visits | Confirmar visita |
| POST /tenant/purchases | Registrar compra |
| POST /tenant/purchases/:id/refunds | Estorno |
| POST /tenant/loyalty/adjustments | Ajuste auditado |
| GET/POST/PATCH /tenant/rewards | Catálogo |
| POST /tenant/redemptions/reserve | Reserva de benefício |
| POST /tenant/redemptions/:id/confirm | Confirmar consumo |
| POST /tenant/redemptions/:id/cancel | Cancelar |
| GET/POST/PATCH /tenant/coupons | Campanhas/cupons |
| GET /tenant/referrals | Indicações |
| GET/POST/PATCH /tenant/segments | Segmentos |
| POST /tenant/segments/:id/preview | Contagem e preview |
| GET/POST/PATCH /tenant/campaigns | Campanhas |
| POST /tenant/campaigns/:id/schedule | Agendamento |
| POST /tenant/campaigns/:id/cancel | Cancelamento |
| GET/POST/PATCH /tenant/automations | Regras |
| POST /tenant/automations/:id/dry-run | Teste sem efeitos reais |
| GET /tenant/reports/:type | Indicadores |
| POST /tenant/exports | Exportação autorizada |
| POST /me/cards/:id/wallet/apple | Solicitar passe Apple |
| POST /me/cards/:id/wallet/google | Solicitar ação de salvar Google |
| GET/POST/PATCH /tenant/integrations | Gestão das integrações |
| POST /integrations/events | Recepção autenticada de eventos comerciais |
| POST /webhooks/:provider | Callbacks externos validados |
| GET /tenant/billing | Plano, uso e assinatura |
| GET /platform/tenants | Admin global |
| PATCH /platform/tenants/:id/status | Estado do tenant, auditado |
| GET /platform/operations | Monitoramento operacional |
| GET /health/live, /health/ready | Saúde sem segredos e prontidão |

Convenções:
- Paginação cursor/limit, filtros validados, limite de página e ordenação estável. Erro padronizado com code, message, requestId e fieldErrors não sensíveis.
- Operações de emissão, ajuste, compra, visita, reserva e resgate exigem header Idempotency-Key. Mesmo payload/chave retorna resultado anterior; chave reutilizada com payload diferente retorna conflito. Inclua ator/namespace apropriado.
- Autorização no serviço e camada de persistência, não só guards de rota. Tokens de operador, cliente e integração não são intercambiáveis.
- Validar regras de transição, limites, versão e unidade em todas as mutações.
- Usar outbox transacional; worker publica efeitos externos e processa no mínimo uma vez com idempotência, sem assumir exactly-once.

## 10. Frontend e experiência

Criar interface original, moderna, clara, em português, sem copiar identidade ou telas do concorrente. Marca Adapter Club, com elementos personalizáveis por estabelecimento. Tema inicial neutro, tokens de cor/tipografia/espaçamento; não definir logo final sem aprovação.

### Painel comercial (desktop responsivo)
- Login, onboarding, dashboard de indicadores e ações rápidas.
- Navegação: Visão geral; Clientes; Atendimento; Programas de fidelidade (carimbos, pontos, cashback); Recompensas; Cupons; Indicações; Campanhas; Automações; Segmentos; Relatórios; Unidades; Personalização; Integrações; Configurações, assinatura e equipe.
- Tela de captação: URL copiável, QR Code com download em PNG/SVG, prévia da página pública e texto sobre usar a mesma URL no NFC.
- Configurador de programa com validação e resumo inteligível das regras antes de publicar.
- Perfil CRM com abas de dados, benefícios, atividades, campanhas e preferências; ações conforme função.
- Atendimento pensado para tablet/celular e desktop: identificar cliente, exibir benefícios, lançar visita/compra, revisar, confirmar, recibo e resgatar. Minimizar cliques, sem confirmar silenciosamente ações irreversíveis.
- Campanhas e automações: editor com preview, estimativa de público, configuração, aprovação de envio pelo comerciante, histórico de status.
- Relatórios com filtros, gráficos/table acessíveis, exportações. Diferenciar ausência de dados de valor zero.

### Portal do cliente (mobile-first)
- Página pública de entrada do estabelecimento sem instalação obrigatória.
- Cadastro/login simples com captura de referência de indicação quando presente e consentimentos separados.
- Cartões do cliente com carimbos/progresso, pontos, cashback, recompensas elegíveis e vencimentos.
- QR/código de identificação para mostrar ao atendente, não para autoatribuir benefício.
- Catálogo, cupons, detalhes de condições, indicações com link copiável, histórico, preferências e privacidade.
- Botões Wallet quando habilitados; PWA opcional com manifesto e ícones próprios. Não exigir instalação, notificações push ou acesso NFC para operar.
- Carregar rapidamente em conexão móvel; não cachear dados privados em service worker sem estratégia segura. Mostrar modo offline e evitar operações de saldo offline.
- Acessibilidade: contraste, tamanho de alvos, navegação teclado, rótulos, leitores de tela, suporte a zoom e redução de movimento.
- Aplicar estados loading, empty, error, success, autorização negada e conexão perdida. Não usar dados de demonstração como se fossem reais.

### Administração da plataforma
- Lista/estado dos tenants, planos e recursos habilitados, estado da assinatura, indicadores agregados, trilhas de auditoria e operações de fila.
- Acesso separado e restrito; ações críticas auditadas, sem expor chaves ou PII desnecessária.
- Habilitar recursos externos com flags por ambiente/tenant e indicar estado de integração (desconectado, teste, homologado, erro).

## 11. Assinaturas e limites

Monetização prevista por assinatura mensal SaaS. Preços, nome dos planos, trial, provedor de cobrança e limites comerciais não foram aprovados definitivamente. Implementar planos configuráveis e entitlement checks no backend, sem hardcode de preço. Oferecer seed fictício para testes.

- Permitir habilitar módulos por plano, limites de unidades, colaboradores, clientes, mensagens/automação e integrações, conforme decisões comerciais futuras.
- Separar billing do programa de benefícios dos clientes. Não cobrar automaticamente sem configuração e homologação do provedor.
- Modelo de estados da assinatura: trial (opcional), ativa, pendente, vencida, cancelada, suspensa. Regras de transição e tolerância parametrizadas.
- Pré-verificação e estado real no backend; nunca apagar benefícios por troca de plano. Fornecer política de acesso/exportação na suspensão.
- Interface exibe período, recursos e uso. Adaptador de cobrança e eventos webhook podem começar em sandbox; ativação real é fase separada e requer aprovação do usuário.

## 12. Segurança, privacidade e prevenção de fraudes

Projetar proteção desde o início. Alinhar tratamento de dados e políticas à LGPD com revisão jurídica/operacional antes da produção; este documento não substitui essa revisão.

- Privilégio mínimo, RBAC + tenant/unit scope; testes de isolamento por objeto e consultas/listagens. Considerar RLS como defesa adicional se compatível com ORM e pooling. Nunca depender somente de IDs difíceis de adivinhar.
- Hash de senha robusto (Argon2id ou equivalente), política de sessão, revogação, recuperação segura, MFA para contas administrativas quando configurável, proteção CSRF se usar cookies, SameSite/Secure/HttpOnly, CORS allowlist restrita.
- OTP de curta validade, hash, uso único, quotas por IP/identificador/tenant, limite de retries e respostas não enumeráveis. Cookies não compartilhados indiscriminadamente entre subdomínios. Não enviar OTP via marketing.
- Rate limits para cadastro, busca, QR de identificação, resgates, webhooks, API externa e exportações. Proteção contra brute force, XSS, injeção, SSRF em webhooks, uploads e abusos.
- Código de captação QR/NFC é público e não é credencial. Código de identificação é temporário e escopado; código de resgate uso único e validação server-side.
- Alertas de atividade suspeita: frequência anormal de visitas, acúmulo manual excessivo, resgates repetidos, autoindicação, ajustes em lote. Gerar revisão, não banir automaticamente sem política.
- Segredos exclusivamente em secret manager/variáveis injetadas com arquivo protegido. Nunca incluir certificados Wallet, tokens WhatsApp, chaves de API ou senhas no Git/log.
- Minimização de dados, finalidade, consentimento quando aplicável, histórico de consentimento e revogação. Marketing opt-out deve efetivamente suprimir mensagens futuras.
- Documentar controlador/operador, política de privacidade, termos de campanha, retenção por categoria, solicitações de titular, exportação, correção e exclusão/anonimização. Preservar registros estritamente necessários conforme política validada.
- Logs com correlação e sanitização; auditoria append-only para mudanças de regra, saldo, resgate, exportação, permissões e suporte. Nunca registrar OTP, token, senha ou cabeçalho de autorização.
- Criptografia em trânsito e backups protegidos; avaliar criptografia de campos sensíveis e rotação de chaves. Segurança de supply chain, dependências travadas e scan de imagens.
- Ativar limites de uso e monitorar tentativas de fraude. Nenhum pagamento direto pelo consumidor faz parte da primeira implementação.

## 13. Infraestrutura e operação

Compose local com PostgreSQL, Redis, API, worker, frontend admin/card, healthchecks, volumes persistentes, bootstrap e seed de desenvolvimento. Configurar .env.example sem valores secretos. Validar env na inicialização, impedir defaults inseguros em produção.

Variáveis sugeridas: DATABASE_URL, REDIS_URL, APP_ENV, ADMIN_URL, CARD_URL, API_URL, SESSION_SECRET ou chaves JWT, OTP_PROVIDER, STORAGE_DRIVER, STORAGE_BUCKET, WHATSAPP_PROVIDER, APPLE_WALLET_ENABLED, GOOGLE_WALLET_ENABLED, LOG_LEVEL. Credenciais externas documentadas por adaptador, nunca incluídas em exemplos reais.

### Regras para o VPS e gateway existente

- Usar nome de projeto Compose adapter-club e serviços/aliases únicos (adapter-club-admin, adapter-club-card, adapter-club-api etc.).
- Manter banco, Redis e worker em rede interna própria. Apenas serviços HTTP necessários ingressam na rede de proxy externa existente, quando autorizados. Não publicar 5432/6379 nem usar portas públicas conflitantes.
- Não recriar/remover proxy_network, gateway vitdoor, containers de outros projetos, volumes, certificados ou configurações compartilhadas. Não usar docker system prune nem docker compose down -v em produção.
- Preparar arquivo Nginx exclusivo do Adapter Club, sem sobrescrever outros virtual hosts; manter backup e procedimento de rollback. Verificar aliases, redes, portas e upstreams reais antes de aplicação.
- Para subdomínio api.club.adapterco.com.br, verificar SAN do certificado: wildcard *.adapterco.com.br não cobre dois níveis. Provisionar certificado apropriado apenas após autorização, sem alterar certificados alheios.
- Antes/depois de mudança, validar nginx -t e saúde dos serviços existentes, inclusive Vitdoor, PixelVec, Seller e Adapter One. Somente reload gracioso após validação. Se algo falhar, abortar, restaurar configuração do Club e repetir verificações.
- Deploy por imagem versionada e immutable tag, migrations com backup e janela de rollback, teste de prontidão antes de redirecionar tráfego. Nunca executar migration irreversível sem aprovação.
- Documentar backup automatizado PostgreSQL e arquivos, testes de restauração em ambiente isolado, política de retenção, plano de recuperação e monitoramento.
- Observabilidade: logs estruturados, tempo/erros de API, filas e backlog, jobs dead-letter, DB/Redis, webhook e pass updates, expiração de credenciais/certificados, alertas sem PII.
- Health endpoints e métricas protegidas quando adequado. Documentar runbooks de indisponibilidade e incidentes.
- Configurar ambientes dev, staging e produção separados; não usar dados reais em staging sem autorização e proteção.

## 14. Roadmap de implementação

Todos os módulos são obrigatórios no escopo. A divisão abaixo é ordem de implementação, não exclusão de funcionalidades.

| Fase | Entregáveis verificáveis |
|---|---|
| 0 — Fundação | Monorepo, Compose local, CI, ambiente, schema/migrations, documentação, auth, tenant/RBAC, testes de isolamento |
| 1 — Captação e carimbos | Onboarding, branding, URL única QR/NFC, cadastro/OTP, cartão web, identificação e registro de visita, ciclo de carimbos, recompensa/resgate auditado, dashboard básico |
| 2 — Benefícios | Ledger completo, pontos, cashback promocional, catálogo, cupons, reservas, estornos, conciliação |
| 3 — CRM e indicações | Perfis, histórico, tags, segmentação, multiunidades, indicação qualificada, relatórios operacionais |
| 4 — Retenção | WhatsApp adaptador, templates, consentimento/opt-out, campanhas, automações, aniversários, filas, relatórios de desempenho; homologação se credenciais disponíveis |
| 5 — Carteiras | Apple Wallet e Google Wallet, atualização de passes e fallback web; testes reais condicionados a contas/certificados |
| 6 — Integrações e SaaS | Eventos API/PDV/e-commerce, adaptador Adapter One, webhooks, planos/entitlements, administração plataforma, billing adaptador e relatórios completos |
| 7 — Preparação lançamento | E2E, segurança, carga, acessibilidade, backups/restore, homologação integrações, staging e checklist de produção |

Em cada fase: registrar pendências, riscos, migrações, comandos de execução, testes e critérios de aceite. Não marcar uma integração real como entregue apenas por mock. Não exigir recursos futuros para usar a fase anterior.

## 15. Testes e critérios de aceite

Criar seed fictício reproduzível com dois tenants isolados, múltiplas unidades, programas representativos, clientes e perfis de operador. Testar com PostgreSQL real isolado e Redis, fakes de integração por padrão.

### Cenários E2E obrigatórios

- Tenant cria programa de cinco carimbos, publica branding e gera QR Code. Decodificar QR gerado em teste e verificar igualdade byte a byte com URL exibida; gravar manualmente essa URL em tag NFC e testar em celulares compatíveis na homologação. Nenhuma leitura concede benefício.
- Cliente abre link, autentica, aceita termos, recusa marketing, acessa seu cartão; repetição de cadastro mantém vínculo único. Cliente não enxerga dados comerciais de terceiros.
- Atendente autorizado identifica cliente, confirma cinco visitas distintas, concede uma recompensa. Retry não duplica visita/carimbo. Nova sequência começa corretamente. Resgate concorrente confirma no máximo uma vez.
- Compra de R$ 100,00 elegível com 1 ponto/R$ e 5% cashback, se ambos permitidos, emite 100 pontos e R$ 5,00. Conferir uso parcial, reservas, cancelamento, vencimento e estorno; projeção coincide com ledger.
- Cupom com limite de um uso não pode ser confirmado duas vezes, inclusive em requisições paralelas. Estoque/limite não fica negativo.
- Indicação válida qualifica após primeira compra; autoindicação, repetição e evento duplicado não recompensam.
- Gerente de uma unidade não atua noutra sem permissão; usuário do tenant A não lista, edita, identifica ou resgata cliente do tenant B, mesmo com IDs válidos. Integração também isolada.
- Segmento dinâmico seleciona clientes corretos. Cliente revoga marketing depois do agendamento: job deve suprimir envio antes de usar provider. Notificação operacional segue finalidade própria.
- Inatividade gera uma execução por janela/ciclo; aniversário executa uma vez por ano no timezone local; simular relógio, horários silenciosos, reinício e falha temporária.
- Evento PDV repetido guarda um resultado; estorno parcial vinculado à venda não duplica reparação. Webhook inválido/replay é rejeitado.
- Wallet: estado não configurado mantém portal web; mock testa criação/atualização/revogação; dispositivo real e credenciais necessários para aceite de integração externa.
- Relatórios reproduzem os dados de seed e fórmulas, distinguem vendas/visitas, denominador zero e eventos revertidos.
- Entitlement bloqueia recursos não contratados no servidor, sem apagar dados; operador sem permissão não chama endpoint diretamente.
- Testar uploads inválidos, OTP expirado, brute force, sessão revogada, CSRF/CORS, autorização por objeto, idempotência com payload diferente e concorrência.
- Testar erro de rede, telas pequenas, estados vazios, navegação por teclado e contraste.
- Teste de backup/restore e recuperação de jobs após restart. Teste de carga representativo, medir gargalos e estabelecer objetivos operacionais após dados reais.

### Definition of Done

- Fluxo funcional de ponta a ponta; frontend consome API real local.
- DTOs, regras, constraints, migrations e auditoria implementados.
- Testes unitários, integração/E2E críticos aprovados; lint, typecheck, build passam.
- Documentação de configuração, API, regras de negócio e limites atualizada.
- Nenhum TODO crítico, credencial real, dado privado indevido ou mock disfarçado de produção.
- Integrações sem acesso externo claramente reportadas como pendentes de homologação.
- Revisão de isolamento, idempotência, reversão, segurança e acessibilidade adequada ao módulo.

## 16. Comandos e primeira entrega do Codex

Adaptar comandos às convenções do projeto; registrar no README os comandos exatos efetivamente testados.

```bash
cp .env.example .env
pnpm install --frozen-lockfile
docker compose up -d postgres redis
pnpm db:migrate
pnpm db:seed
pnpm dev
pnpm lint
pnpm typecheck
pnpm test
pnpm test:e2e
pnpm build
```

Na ausência de lockfile, gerar inicialmente com instalação normal e fazer commit antes de usar --frozen-lockfile no CI.

Primeira ação: inspecionar o repositório e elaborar plano de execução baseado nas fases. A primeira entrega deve permitir subir o ambiente local, criar dois tenants com isolamento comprovado, autenticar operador, cadastrar cliente pelo link público e registrar primeira visita autorizada. Prosseguir para os demais módulos até cumprir o roadmap.

## 17. Decisões pendentes, sem bloquear o início

- Provedor e preços finais dos planos, período de avaliação e limites comerciais.
- Logo/identidade visual final da Adapter Club.
- Domínios e política de deploy definitivos.
- Canal/provedor OTP, credenciais e modalidade de onboarding WhatsApp.
- Contas Apple/Google Wallet, certificados e homologação.
- Provedor de cobrança de assinaturas, condições comerciais, textos legais e política de retenção.
- Contrato concreto com Adapter One e e-commerces; não presumir endpoints que ainda não foram verificados.

Adotar defaults seguros e mocks identificados onde necessário, sem assumir compromissos comerciais, legais ou despesas. Todas as decisões aqui propostas devem ser revisadas pelo proprietário antes de lançamento real.

**Regra final:** Adapter Club é um único produto; QR Code e NFC compartilham o mesmo link. Não criar um produto separado nem complexidade desnecessária para NFC.
