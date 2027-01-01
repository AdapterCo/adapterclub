# Segurança e privacidade

## Controles em vigor

| Risco | Controle |
|---|---|
| Vazamento entre empresas | RLS forçado, chaves compostas e papel sem `BYPASSRLS` ([ADR 0002](../adr/0002-isolamento-e-saldos.md)) |
| Rota esquecida sem proteção | Rota sem decorator de acesso é negada |
| Sessão roubada | Cookie HttpOnly e SameSite=Lax, token guardado como hash, rotação com detecção de reuso |
| CSRF | Conferência de `Origin` em toda mutação |
| Senha do operador descoberta | Verificação em duas etapas, obrigatória em staging e produção para proprietários ([ADR 0013](../adr/0013-conta-e-cancelamento-de-visita.md)) e para a administração ([ADR 0008](../adr/0008-preparacao-lancamento.md)); opcional para o resto da equipe |
| Empresa criada com o e-mail de outra pessoa | Só vai ao ar depois que um proprietário confirma o e-mail |
| Página enviando dados a outro servidor | CSP limita as conexões à própria API |
| Força bruta | Login: 10 tentativas por conta e rede, 60 por rede e 100 por conta a cada 15 minutos. Limites por IP e telefone; OTP com tentativas limitadas; senhas em Argon2 |
| Descobrir quem tem conta | Respostas iguais em OTP e recuperação de senha. Exceção aceita: o cadastro mostra se o número já tem cartão naquele clube, com limite por IP |
| Tomar o cartão de outra pessoa | O cartão existente só abre em outro aparelho com liberação da equipe; pedido de 10 minutos, uso único, auditado |
| Cadastro com número alheio | Sem confirmação da loja, não usa benefícios nem recebe mensagens |
| Fraude de carimbos | Só a equipe confirma visita; intervalo mínimo; idempotência; auditoria |
| Uso duplicado de cupom ou saldo | Reserva e confirmação com a conta bloqueada; limite contado na mesma transação |
| Adivinhar cupom | Resposta única para código inválido e limite de tentativas por operador |
| Autoindicação e contas repetidas | Benefício só com visita ou compra, comparação de dados, limite mensal e alertas |
| Filtro usado para injetar SQL | Campos e operadores fechados, sempre com parâmetros |
| Fórmula em planilha exportada | Células neutralizadas; arquivo só para quem pediu, com registro em auditoria |
| Oferta sem autorização | Consentimento conferido no envio, com o cliente travado; saída por SAIR, pelo WhatsApp ou pelo cartão |
| Webhook falso ou repetido | Assinatura HMAC sobre o corpo original; chave única por evento; empresa definida pelo número conectado |
| Token do WhatsApp exposto | Cifrado com AES-256-GCM por empresa; fora de respostas, logs e auditoria |
| Cartão da carteira visto ou copiado por outra pessoa | Sem nome, telefone ou e-mail; o código só identifica, não confirma resgate, e muda ao emitir de novo |
| Passe da Apple lido por terceiros | Token próprio por passe, derivado e fora do banco; mesma resposta para passe inexistente e token errado |
| Credencial de carteira exposta | Só o caminho do arquivo vai para o ambiente; falhas registram apenas um código |
| Chave de integração exposta | Só o hash fica no banco; permissões por chave, vencimento, troca com convivência e revogação imediata |
| Integração usada fora do lugar | Empresa definida pela chave; unidades limitadas; a chave não abre o painel nem o cartão |
| Webhook de saída usado para alcançar a rede interna | Só https público; o IP é conferido na conexão; sem redirecionamento |
| Aviso de cobrança falso ou repetido | HMAC com tolerância de 5 minutos, id único e descarte do que chega fora de ordem |
| Suporte vendo dados demais | Motivo, prazo de até 2 horas, só leitura, telefone mascarado e registro na auditoria da empresa |
| Upload malicioso | Imagem é decodificada e regravada em WebP; tipo real e tamanho conferidos |
| Segredo em log | Registro sem corpo, cookie, `Authorization`, OTP ou token |
| Configuração insegura | Ambiente validado na inicialização; simuladores proibidos em produção |

O QR de identificação do cliente dura 3 minutos e não concede benefício. O QR do cartão da carteira é fixo e equivale a informar o telefone: serve para achar o cadastro. Em programas que não exigem o código do cliente, a equipe pode concluir o resgate depois de identificar por qualquer um dos meios; quem quiser mais proteção deve exigir o código. A leitura pela câmera acontece no aparelho do atendente.

## Dados pessoais

Coletamos nome e celular; e-mail e nascimento são opcionais. Cada empresa só vê seus próprios clientes, mesmo que a pessoa participe de vários clubes. Aceite dos termos e autorização de marketing são registros separados, com a versão do texto e a data.

O cliente pode pedir cópia, correção ou exclusão pelo cartão. A empresa responde em Pendências, e o cliente vê a resposta no cartão. A exclusão remove a identificação, apaga o conteúdo das mensagens e preserva os valores; os limites estão na [ADR 0004](../adr/0004-crm-segmentos-indicacoes.md).

## Retenção automática

Prazos técnicos provisórios, a confirmar com o jurídico:

| Dado | Prazo |
|---|---|
| Limites de tentativa | ao vencer |
| Códigos OTP, de identificação e pedidos de novo aparelho | 1 dia após vencer |
| Sessões e links de senha | 30 dias após vencer |
| Chaves de idempotência e eventos entregues | 30 dias |
| Arquivos exportados | 24 horas |
| Identificadores de webhooks recebidos | 30 dias |
| Entregas de webhook | 30 dias se entregues; 90 nos demais casos |
| Eventos de teste de integrações | 30 dias |
| Registro do iPhone em cartão desativado | 30 dias |
| Sessões de captação e links de indicação sem cadastro | 400 dias |

Cadastro, ledger, auditoria, histórico de mensagens e o código derivado do telefone de quem foi excluído não têm prazo automático. Após a exclusão, respostas de idempotência podem conter o nome por até 30 dias, e cópias de segurança seguem o prazo do backup.

Com o WhatsApp ligado, telefone, primeiro nome e o texto da mensagem vão para a Meta. O aviso de privacidade precisa dizer isso antes do primeiro envio real.

Com as carteiras ligadas, saldo, programa, recompensas prontas e o código do cartão vão para o Google. Na Apple, o aparelho busca o cartão direto na nossa API, e a Apple recebe só um aviso vazio com o identificador do aparelho. O aviso de privacidade precisa citar isso.

Integrações recebem o primeiro nome, os saldos e o código interno do cliente. Eventos recebidos são guardados sem telefone nem código do cartão, só com o final do telefone, e não têm prazo automático. A empresa responde pelo sistema que conecta, e o aviso de privacidade precisa citar isso.

## Pendências

- Confirmação do e-mail no cadastro. Por isso, conta que já existe só entra em outra equipe com a senha atual dela ([ADR 0012](../adr/0012-equipe-sem-convite.md)).
- Textos legais definitivos; os atuais são modelos.
- Primeira execução do CI, com varredura de dependências e imagens.
- Teste de invasão por terceiros antes de abrir para muitas empresas.

### Dependências

`effect`, `mysql2` e `semver` foram corrigidos por `overrides` em `pnpm-workspace.yaml`. Resta `cron-parser` 4.9.0, moderado, que depende de nova versão do BullMQ; não usamos expressões cron.

As imagens que rodam não levam `npm`, `pnpm` nem `yarn`. O CI falha com aviso alto ou crítico que já tenha correção.

Papéis, mapa de dados e pedidos dos titulares estão em [dados pessoais](lgpd.md).
