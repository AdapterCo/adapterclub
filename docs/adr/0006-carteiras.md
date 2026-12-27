# 0006: Apple Wallet e Google Wallet

Situação: aceita em 27/12/2026. Complementa as ADRs [0002](0002-isolamento-e-saldos.md) e [0005](0005-mensagens-campanhas-automacoes.md).

## Um cartão por clube

- Cada cliente tem no máximo um cartão ativo por carteira em cada empresa. Ele reúne todos os programas; `program_id` guarda o que está em destaque. Um cartão por programa encheria a carteira de quem participa de carimbos, pontos e cashback.
- As contas da Apple e do Google são da plataforma. Cada empresa tem a própria classe no Google.

## O que o cartão pode fazer

- Ele mostra um resumo e identifica o cliente. Não leva nome, telefone ou e-mail.
- O QR tem um código fixo de 12 caracteres, diferente do código de 3 minutos do cartão web. O fixo só acha o cadastro; o temporário continua sendo o único que confirma resgate quando o programa exige.
- Não usamos NFC da carteira nem Smart Tap. NFC no Adapter Club é só a URL pública.
- Mudança de saldo não gera notificação na tela: o cliente não pediu por ela.

## Atualização

- O banco é a verdade. Gatilhos marcam o cartão na **mesma transação** da mudança, então nenhuma alteração se perde, inclusive as feitas por rotinas. Eles rodam no commit, para a trava do cartão ser sempre a última.
- O worker calcula o conteúdo, compara com o último e só envia se mudou. O envio é sempre do conteúdo inteiro, e por isso repetir é seguro.
- Uma mudança durante o envio pede outra passada. Falhas esperam de 30 segundos a 6 horas. Todo cartão ativo é conferido de hora em hora, e o do Google é reenviado por inteiro a cada 7 dias.
- Na Apple, o servidor manda um aviso vazio, e o iPhone baixa o cartão. "Atualizado" quer dizer que o aviso foi aceito, não que o aparelho já baixou.

## Revogação

- Desativar é definitivo para aquele cartão. Emitir de novo gera outro número e outro código, e um celular perdido não volta a receber dados.
- Programa pausado, cadastro inativo e empresa suspensa deixam o cartão sem validade enquanto durarem.

## Assinatura sem dependência nova

O arquivo da Apple precisa de ZIP e PKCS#7. Escrevemos os dois em `packages/domain/src/pkpass.ts`, sobre `node:crypto`, em vez de incluir uma biblioteca de criptografia inteira. O OpenSSL confere a assinatura nos testes. Se o formato exigir mais do que isso, a troca por biblioteca fica restrita a esse arquivo.

## Falha de credencial

Certificado vencido ou arquivo errado desliga só a carteira, com motivo no log e no painel. A API não deixa de iniciar por isso.
