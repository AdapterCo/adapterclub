# Roteiro de lançamento

Situação em 01/01/2027: o sistema roda em staging, em `club.adapterco.com.br`, só com dados fictícios. **Não está pronto para produção.** Falta tudo o que está sem marca abaixo.

## 1. Antes de qualquer cliente real

Depende do proprietário:

- [x] Um e-mail real de recuperação de senha entregue pelo [SMTP](../integrations/README.md#e-mail-por-smtp). Sem SMTP a produção não inicia.
- [ ] Revisão jurídica dos termos, do aviso de privacidade, dos prazos de retenção e do cashback. Ver [dados pessoais](../security/lgpd.md).
- [ ] Revisão contábil do cashback.
- [x] `club.adapterco.com.br` no ar com https, pelo Cloudflare e pelo Traefik.
- [x] Autorização para usar o VPS, com espaço e memória conferidos.
- [ ] Planos, preços, dias de avaliação e de tolerância. Até lá, todas as empresas têm acesso completo.
- [x] Identidade visual, aprovada em 28/12/2026.
- [ ] Cópia de segurança diária agendada e restaurada uma vez. O proprietário adiou em 28/12/2026.
- [x] Confirmação do e-mail de quem cria uma empresa ([ADR 0013](../adr/0013-conta-e-cancelamento-de-visita.md)). Falta conferir um envio real.

Pode ficar para depois do piloto, com o recurso desligado: WhatsApp, Apple Wallet, Google Wallet, cobrança e PDVs. Os passos de cada um estão em [integrações](../integrations/README.md).

## 2. Staging

1. O repositório é público, por escolha do proprietário: nunca envie `.env`, senhas, chaves, certificados ou dados de clientes.
2. Confirme que o CI passou e publicou as imagens.
3. Siga o [deploy na VPS](../operations/README.md#deploy-na-vps-com-traefik), em `club.adapterco.com.br`. Use só dados fictícios.
4. Mantenha `OTP_PROVIDER=off`. Com `EMAIL_PROVIDER=dev`, os links de recuperação e de confirmação aparecem em `/plataforma/operacao`, só para a administração. Com `smtp`, eles vão para o e-mail da pessoa.
5. Cadastre-se no painel, rode `platform:admin` e ligue a verificação em duas etapas. Proprietários de loja também precisam dela para abrir o painel.
6. Confira o IP: erre a senha de dois aparelhos em redes diferentes e veja se os limites são separados. Se não forem, o Traefik não está vendo o IP do Cloudflare; confira a [ADR 0009](../adr/0009-traefik-dominio-unico.md).
7. Rode a cópia de segurança e o ensaio de restauração.
8. Reinicie o Redis, o worker e a API durante o uso. Nada pode se perder nem duplicar.

## 3. Homologação em aparelhos reais

Faça em staging e anote aparelho, sistema, navegador, data e resultado.

| Teste | iPhone, Safari | Android, Chrome | Esperado |
|---|---|---|---|
| Ler o QR impresso pela câmera | [ ] | [ ] | Abre a página da empresa |
| Encostar na tag NFC gravada com a mesma URL | [ ] | [ ] | Abre exatamente a mesma página, sem dar carimbo |
| Cadastro com nome e celular, recusando ofertas | [ ] | [ ] | Cartão abre na hora, sem ofertas |
| Confirmação do cliente pelo atendente | [ ] | [ ] | Benefícios liberados; antes disso, só acumula |
| Mesmo celular em outro aparelho, liberado pela loja | [ ] | [ ] | Cartão abre no novo e some do antigo |
| Fechar o navegador e abrir de novo no dia seguinte | [ ] | [ ] | Cartão continua aberto |
| Leitura do QR do cliente pelo atendente | [ ] | [ ] | Cliente identificado em poucos segundos |
| Visita, compra, resgate e estorno | [ ] | [ ] | Saldo igual no painel e no cartão |
| Perder a rede ao confirmar e tentar de novo | [ ] | [ ] | Um só lançamento |
| VoiceOver ou TalkBack no cadastro e no cartão | [ ] | [ ] | Campos, erros e saldos lidos em ordem |
| Texto do sistema no maior tamanho | [ ] | [ ] | Nada cortado |

Para gravar a tag, copie a URL em QR Code e NFC e grave como endereço, com qualquer aplicativo de gravação. Compare com o QR antes de bloquear a tag.

## 4. Entrada em produção

Só depois de staging aprovado e com autorização por escrito.

- [ ] Cópia de segurança feita e restaurada no mesmo dia.
- [ ] `.env` com `APP_ENV=production`, provedores reais, permissão 600 e segredos novos.
- [ ] Alertas de [`infra/monitoring/alerts.yml`](../../infra/monitoring/alerts.yml) ligados e um disparo de teste recebido.
- [ ] Duas pessoas com acesso à administração, ambas com verificação em duas etapas.
- [ ] Contato para incidentes e para pedidos de dados pessoais definidos.
- [ ] Saúde dos projetos vizinhos registrada antes e depois.
- [ ] Primeiro cadastro, visita e resgate reais feitos pela própria equipe.

**Voltar atrás** se houver erro em mais de 1% das requisições por 5 minutos, saldo divergente ou projeto vizinho afetado. O procedimento está em [operação](../operations/README.md).

## 5. Piloto

Comece com uma empresa por duas semanas. Avance quando não houver saldo divergente, os alertas críticos estiverem resolvidos e a equipe da loja atender sem ajuda.

## Metas iniciais de operação

São propostas. Revise com os dados do piloto.

| Meta | Valor | Medido em 27/12/2026 |
|---|---|---|
| Resposta comum, p95 | até 500 ms | 306 ms com 40 pessoas simultâneas |
| Relatórios e segmentos | até 3 s | até 2 s com 20 mil clientes |
| Erros do servidor | abaixo de 0,1% | nenhum na carga |
| Disponibilidade mensal | 99,5% | a medir |
| Perda máxima de dados | 24 horas, pela cópia diária | a ensaiar no servidor |
| Tempo para restaurar | 2 horas | a ensaiar no servidor |

A medição usou um computador de desenvolvimento, uma só instância da API e 265 MB de dados. Repita em staging com `pnpm test:load`; ele cria e apaga um banco próprio.
