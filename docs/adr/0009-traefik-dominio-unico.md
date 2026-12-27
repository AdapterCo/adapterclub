# ADR 0009: Traefik e domínio único

Situação: aceita em 27/12/2026, por decisão do proprietário. Substitui o Nginx e os três domínios previstos na especificação.

## Decisão

- Tudo atende em `https://club.adapterco.com.br`, atrás do Traefik que já roda na VPS. Um só nome no DNS e um só certificado.
- As rotas são rótulos dos containers do Club. O Traefik não é reiniciado nem tem arquivo alterado.

| Caminho | Vai para |
|---|---|
| `/v1` | API |
| `/c/`, `/cartoes`, `/cartao-assets/`, `/manifest.webmanifest` | Cartão do cliente |
| O resto | Painel |

`/c/{codigo}` continua sendo o endereço permanente do QR Code e do NFC. A lista de cartões saiu da raiz e passou para `/cartoes`.

A entrada `http` só redireciona para `https`. Rede, entradas e emissor de certificados são os que as outras aplicações já usam.

## Proteção das outras aplicações

- Nenhuma porta publicada, rede do Traefik declarada como externa e limite de memória em cada container, 1,6 GB no total.
- Serviços com nome único. O Compose publica o nome do serviço na rede compartilhada: um `api` ou `redis` do Club poderia receber o tráfego de outro projeto, ou o contrário.
- Nada é construído na VPS, que não tem swap. O CI constrói, ensaia e publica as mesmas imagens; a VPS só baixa.
- O CI ensaia o deploy com a montagem da VPS (Swarm, rede `traefik9`, Traefik 3.6.7) e um vizinho que usa justamente esses nomes.

Medição local em 27/12/2026, com 20 mil clientes e 40 pessoas simultâneas: API 266 MB, worker 177 MB, painel 157 MB e cartão 200 MB no pico.

## IP do visitante

O Traefik descarta o `X-Forwarded-For` recebido, e mudar isso exigiria alterar a configuração de todos os projetos. A API usa então o `CF-Connecting-IP`, só quando a conexão veio de um endereço do Cloudflare. A lista está em `apps/api/src/client-ip.ts` e precisa ser conferida de tempos em tempos.

## Consequência

Painel e cartão passam a ter a mesma origem. As sessões continuam em cookies diferentes e uma não vale pela outra, mas a conferência de origem já não separa uma tela da outra. Uma falha de script no cartão alcançaria o painel aberto no mesmo navegador. O texto das empresas nunca é interpretado como HTML, e a CSP segue ativa. Se um dia for preciso separar, basta voltar a usar nomes diferentes.
