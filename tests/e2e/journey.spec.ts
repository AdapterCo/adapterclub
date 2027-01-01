import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
import { PORTS } from '../../playwright.config.ts';
import { emailLink, join, mobile } from './helpers.ts';

const ADMIN = `http://localhost:${PORTS.site}`;
const CARD = `http://localhost:${PORTS.site}`;
const API = `http://localhost:${PORTS.site}/v1`;
const PASSWORD = 'senha-ficticia-123';
const PHONE = '11900000001';

test.describe.configure({ mode: 'serial' });

let owner: Page;
let customer: Page;
let link: string;

/** Sem violações WCAG A/AA e sem rolagem horizontal da página. */
async function audit(page: Page, name: string) {
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`), name).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${name}: rolagem horizontal`).toBeLessThanOrEqual(0);
  await page.screenshot({ path: `test-results/telas/${name}.png`, fullPage: true });
}
/** O e-mail sai em segundo plano: até lá, o simulador responde com corpo vazio. */
const lastMessage = async (to: string) => (await (await fetch(`${API}/dev/messages?to=${encodeURIComponent(to)}`)).json().catch(() => null)) as { code: string; link: string } | null;

test.beforeAll(async ({ browser }) => {
  owner = await (await browser.newContext({ locale: 'pt-BR' })).newPage();
  customer = await mobile(browser);
});
test.afterAll(async () => {
  await owner.context().close();
  await customer.context().close();
});

test('proprietário cria a empresa, a recompensa e o programa, e publica', async () => {
  await owner.goto(ADMIN);
  await expect(owner).toHaveURL(/\/entrar$/);
  await audit(owner, 'painel-entrar');
  await owner.getByRole('link', { name: 'Criar conta' }).click();
  await owner.getByLabel('Seu nome').fill('Dona Fictícia');
  await owner.getByLabel('E-mail').fill('dona@exemplo.test');
  await owner.getByLabel('Senha').fill('curta');
  await owner.getByRole('button', { name: 'Criar conta' }).click();
  await expect(owner.getByLabel('Senha')).toHaveAttribute('aria-invalid', 'true');
  await owner.getByLabel('Senha').fill(PASSWORD);
  await owner.getByRole('button', { name: 'Criar conta' }).click();

  await owner.getByLabel('Nome do estabelecimento').fill('Barbearia Exemplo');
  await owner.getByLabel('Nome da primeira unidade').fill('Centro');
  await owner.getByRole('button', { name: 'Criar empresa' }).click();
  await expect(owner.getByRole('heading', { name: 'Prepare seu clube' })).toBeVisible();
  await expect(owner.getByRole('button', { name: 'Publicar página' })).toBeDisabled();
  await audit(owner, 'painel-inicio-vazio');

  await owner.goto(`${ADMIN}/personalizacao`);
  await owner.getByLabel('Cor principal').fill('#1f4d3a');
  await owner.getByLabel('Chamada').fill('Seu décimo corte é por nossa conta');
  await audit(owner, 'painel-personalizacao');
  await owner.getByRole('button', { name: 'Publicar personalização' }).click();
  await expect(owner.getByText('Personalização publicada.')).toBeVisible();

  await owner.goto(`${ADMIN}/recompensas`);
  await owner.getByRole('button', { name: 'Cadastrar recompensa' }).click();
  await owner.getByLabel('Nome').fill('Corte grátis');
  await owner.getByRole('button', { name: 'Salvar recompensa' }).click();
  await expect(owner.getByRole('heading', { name: 'Corte grátis' })).toBeVisible();
  await audit(owner, 'painel-recompensas');

  await owner.goto(`${ADMIN}/programas`);
  await owner.getByRole('button', { name: 'Criar programa de carimbos' }).click();
  await owner.getByLabel('Carimbos para completar').fill('5');
  await owner.getByLabel('Intervalo mínimo entre visitas').selectOption({ label: 'Sem intervalo' });
  await expect(owner.getByText('Junte 5 carimbos e ganhe: Corte grátis.')).toBeVisible();
  await audit(owner, 'painel-programa-editor');
  await owner.getByRole('button', { name: 'Revisar e publicar' }).click();
  await owner.getByRole('dialog').getByRole('button', { name: 'Publicar programa' }).click();
  await expect(owner.getByText('Publicado', { exact: true })).toBeVisible();

  // Sem confirmar o e-mail, a página não vai ao ar.
  await owner.goto(ADMIN);
  await expect(owner.getByRole('button', { name: 'Publicar página' })).toBeDisabled();
  await owner.getByRole('button', { name: 'Reenviar link' }).click();
  await expect(owner.getByText('Link enviado.')).toBeVisible();
  await audit(owner, 'painel-confirmar-email');
  await owner.goto(await emailLink('dona@exemplo.test', 'confirmar-email'));
  await audit(owner, 'confirmar-email');
  await owner.getByRole('button', { name: 'Confirmar e-mail' }).click();
  await expect(owner.getByText('E-mail confirmado.')).toBeVisible();
  await owner.getByRole('link', { name: 'Abrir o painel' }).click();
  await owner.getByRole('button', { name: 'Publicar página' }).click();
  await expect(owner.getByRole('heading', { name: 'Desempenho' })).toBeVisible();

  await owner.goto(`${ADMIN}/captacao`);
  link = await owner.getByTestId('capture-url').innerText();
  expect(link).toMatch(new RegExp(`^${CARD}/c/[\\w-]+$`));
  await audit(owner, 'painel-captacao');
});

test('cliente entra pelo link sem ganhar nada por abrir a página', async () => {
  await customer.goto(link);
  await expect(customer.getByRole('heading', { name: 'Seu décimo corte é por nossa conta' })).toBeVisible();
  await expect(customer.getByLabel('Seu celular com DDD')).toBeVisible();
  await audit(customer, 'cliente-entrada');
  await customer.getByLabel('Seu nome').fill('Ana Fictícia');
  await customer.getByLabel('Seu celular com DDD').fill(PHONE);
  await customer.getByRole('button', { name: 'Entrar no clube' }).click();
  await expect(customer.getByText('Aceite os termos do programa para participar')).toBeVisible();
  await expect(customer.getByLabel(/Quero receber promoções/)).not.toBeChecked();
  await customer.getByLabel('Li e aceito os termos do programa').check();
  await audit(customer, 'cliente-cadastro');
  await customer.getByRole('button', { name: 'Entrar no clube' }).click();
  await expect(customer.getByRole('img', { name: '0 de 5 carimbos' })).toBeVisible();

  await expect(customer.getByText('ela confirma seu cadastro na hora')).toBeVisible();

  // Reabrir o link (QR, NFC ou URL) leva ao mesmo cartão, sem carimbo. A câmera do celular abre uma aba nova.
  const again = await customer.context().newPage();
  // A página redireciona antes de terminar de carregar.
  await again.goto(link, { waitUntil: 'commit' });
  await expect(again).toHaveURL(customer.url());
  await expect(again.getByRole('img', { name: '0 de 5 carimbos' })).toBeVisible();
  await again.close();
});

test('atendente identifica pelo código e cinco visitas geram a recompensa', async () => {
  await customer.getByRole('button', { name: 'Mostrar código' }).click();
  const code = await customer.getByTestId('card-code').innerText();
  await audit(customer, 'cliente-codigo');
  await customer.getByRole('button', { name: 'Fechar' }).click();

  await owner.goto(`${ADMIN}/atendimento`);
  await owner.getByLabel('Código do cartão ou telefone').fill(code);
  await owner.getByRole('button', { name: 'Buscar cliente' }).click();
  await expect(owner.getByRole('heading', { name: 'Ana Fictícia' })).toBeVisible();
  await expect(owner.getByRole('heading', { name: 'Primeira vez deste cliente' })).toBeVisible();
  await audit(owner, 'painel-confirmar-cliente');
  await owner.getByRole('button', { name: 'Confirmar cliente' }).click();
  await expect(owner.getByText('Cliente confirmado.')).toBeVisible();
  for (let visit = 1; visit <= 5; visit++) {
    if (visit > 1) {
      await owner.getByLabel('Código do cartão ou telefone').fill(PHONE);
      await owner.getByRole('button', { name: 'Buscar cliente' }).click();
    }
    if (visit === 2) {
      // Valor e carimbo na mesma confirmação, sem marcar nada a mais.
      await expect(owner.getByLabel('Dar o carimbo da visita')).toBeChecked();
      await owner.getByLabel('Valor da compra, em reais').fill('45');
      await owner.getByRole('button', { name: 'Conferir e registrar' }).click();
      await owner.getByRole('button', { name: 'Confirmar compra paga' }).click();
      await expect(owner.getByText('Compra confirmada: R$ 45,00.')).toBeVisible();
      await expect(owner.getByText('Cartão fidelidade: +1 carimbo')).toBeVisible();
      await expect(owner.getByRole('button', { name: 'Dar só o carimbo' })).toHaveCount(0);
      await owner.getByRole('button', { name: 'Atender outro cliente' }).click();
      continue;
    }
    // Clique duplo não pode gerar dois carimbos.
    await owner.getByRole('button', { name: 'Dar só o carimbo' }).dblclick();
    await expect(owner.getByText(visit < 5 ? `Cartão com ${visit} de 5.` : 'O cliente completou o cartão e ganhou a recompensa.')).toBeVisible();
    if (visit === 3) await audit(owner, 'painel-atendimento');
    await owner.getByRole('button', { name: 'Atender outro cliente' }).click();
  }
  await customer.reload();
  await expect(customer.getByRole('heading', { name: 'Suas recompensas' })).toBeVisible();
  await audit(customer, 'cliente-cartao-com-recompensa');
  await customer.getByRole('link', { name: 'Meus cartões' }).click();
  await expect(customer.getByRole('link', { name: /^Barbearia Exemplo/ })).toContainText('1 recompensa para usar');
  await audit(customer, 'cliente-meus-cartoes');
  await customer.getByRole('link', { name: /^Barbearia Exemplo/ }).click();
});

test('resgate: cancelar devolve a recompensa e confirmar consome uma única vez', async () => {
  await owner.getByLabel('Código do cartão ou telefone').fill(PHONE);
  await owner.getByRole('button', { name: 'Buscar cliente' }).click();
  await owner.getByRole('button', { name: 'Entregar' }).click();
  await owner.getByRole('button', { name: 'Cancelar resgate' }).click();
  await expect(owner.getByRole('dialog')).toBeHidden();
  await owner.getByRole('button', { name: 'Entregar' }).click();
  await expect(owner.getByRole('dialog')).toBeVisible();
  await audit(owner, 'painel-resgate');
  await owner.getByRole('button', { name: 'Confirmar entrega' }).click();
  await expect(owner.getByText('Resgate confirmado: Corte grátis.')).toBeVisible();
  await expect(owner.getByRole('button', { name: 'Entregar' })).toHaveCount(0);
  await customer.reload();
  await expect(customer.getByText('Usada')).toBeVisible();

  await owner.goto(ADMIN);
  await expect(owner.locator('dl > div', { hasText: 'Recompensas resgatadas' })).toContainText('1');
  await audit(owner, 'painel-visao-geral');
});

test('cliente controla o consentimento e registra pedido de privacidade', async () => {
  const marketing = customer.getByLabel(/Receber promoções/);
  await expect(marketing).not.toBeChecked();
  await marketing.click();
  await expect(marketing).toBeChecked();
  await customer.reload();
  await expect(marketing).toBeChecked();
  await customer.getByText('Fazer um pedido sobre meus dados').click();
  await customer.getByLabel('O que você precisa').selectOption('deletion');
  await customer.getByRole('button', { name: 'Enviar pedido' }).click();
  await expect(customer.getByText('Pedido registrado.')).toBeVisible();
});

test('atendente cadastrado só vê e faz o que o perfil permite', async ({ browser }) => {
  await owner.goto(`${ADMIN}/equipe`);
  await owner.getByRole('button', { name: 'Cadastrar pessoa' }).click();
  const form = owner.getByRole('dialog');
  await form.getByLabel('Nome').fill('Atendente Fictício');
  await form.getByLabel('E-mail').fill('atendente@exemplo.test');
  await form.getByLabel('Senha inicial').fill(PASSWORD);
  await owner.getByLabel('Centro').check();
  await audit(owner, 'painel-cadastro-equipe');
  await form.getByRole('button', { name: 'Cadastrar pessoa' }).click();
  await expect(owner.getByText('Pessoa cadastrada. Ela já pode entrar')).toBeVisible();

  const attendant = await mobile(browser);
  // Troca a senha inicial pelo e-mail e entra com a nova.
  await attendant.goto(`${ADMIN}/recuperar-senha`);
  await attendant.getByLabel('E-mail da conta').fill('atendente@exemplo.test');
  await attendant.getByRole('button', { name: 'Enviar link' }).click();
  await expect(attendant.getByRole('heading', { name: 'Confira seu e-mail' })).toBeVisible();
  await expect.poll(async () => (await lastMessage('atendente@exemplo.test'))?.link).toContain('/redefinir-senha#');
  await attendant.goto((await lastMessage('atendente@exemplo.test'))!.link);
  await attendant.getByLabel('Nova senha').fill('senha-trocada-456');
  await attendant.getByRole('button', { name: 'Salvar' }).click();
  await expect(attendant.getByLabel('Nova senha')).toBeHidden();
  await attendant.goto(`${ADMIN}/entrar`);
  await attendant.getByLabel('E-mail').fill('atendente@exemplo.test');
  await attendant.getByLabel('Senha', { exact: true }).fill('senha-trocada-456');
  await attendant.getByRole('button', { name: 'Entrar', exact: true }).click();
  await attendant.getByRole('button', { name: 'Menu' }).click();
  await expect(attendant.getByRole('link', { name: 'Atendimento' })).toBeVisible();
  await expect(attendant.getByRole('link', { name: 'Equipe' })).toHaveCount(0);
  await attendant.goto(`${ADMIN}/equipe`);
  await expect(attendant.getByRole('heading', { name: 'Acesso não liberado' })).toBeVisible();
  await attendant.goto(`${ADMIN}/atendimento`);
  await audit(attendant, 'painel-atendimento-celular');
  await attendant.context().close();
});

test('clientes, unidades e configurações carregam dados reais', async () => {
  await owner.goto(`${ADMIN}/clientes`);
  await owner.getByRole('link', { name: 'Ana Fictícia' }).click();
  await owner.getByRole('button', { name: 'Atividades' }).click();
  await expect(owner.getByText('Recompensa resgatada').first()).toBeVisible();
  await audit(owner, 'painel-cliente');
  await owner.getByRole('button', { name: /^Cancelar a visita de/ }).first().click();
  const dialog = owner.getByRole('dialog');
  await dialog.getByLabel('Motivo').fill('Registrada no cliente errado');
  await audit(owner, 'painel-cancelar-visita');
  await dialog.getByRole('button', { name: 'Cancelar visita' }).click();
  await expect(dialog.getByText('o carimbo e a recompensa foram mantidos')).toBeVisible();
  await dialog.getByRole('button', { name: 'Fechar' }).last().click();
  await expect(owner.getByText('Visita cancelada')).toBeVisible();
  await owner.goto(`${ADMIN}/unidades`);
  await owner.getByRole('button', { name: 'Cadastrar unidade' }).click();
  await owner.getByLabel('Nome').fill('Bairro Alto');
  await owner.getByRole('button', { name: 'Salvar unidade' }).click();
  await expect(owner.getByRole('heading', { name: 'Bairro Alto' })).toBeVisible();
  await audit(owner, 'painel-unidades');
  await owner.goto(`${ADMIN}/configuracoes`);
  await audit(owner, 'painel-configuracoes');
});

test('em outro celular, o cartão só abre depois que a loja libera', async ({ browser }) => {
  const next = await mobile(browser);
  await next.goto(link);
  await join(next, 'Ana Fictícia', PHONE, 'taken');
  await expect(next.getByRole('heading', { name: 'Este número já tem cartão' })).toBeVisible();
  await next.getByRole('button', { name: 'Estou na loja, mostrar código' }).click();
  const code = await next.getByTestId('device-code').innerText();
  await audit(next, 'cliente-liberar-celular');

  await owner.goto(`${ADMIN}/atendimento`);
  await owner.getByLabel('Código do cartão ou telefone').fill(code);
  await owner.getByRole('button', { name: 'Buscar cliente' }).click();
  await expect(owner.getByRole('heading', { name: 'Liberar o cartão neste celular?' })).toBeVisible();
  await expect(owner.getByRole('button', { name: /Conferir e registrar|Dar só o carimbo/ })).toHaveCount(0);
  await audit(owner, 'painel-liberar-celular');
  await owner.getByRole('button', { name: 'Liberar cartão' }).click();
  await expect(owner.getByText('Cartão liberado no novo celular.')).toBeVisible();

  // A tela do cliente confere sozinha.
  await expect(next.getByText('Olá, Ana')).toBeVisible();
  await customer.goto(`${CARD}/cartoes`);
  await expect(customer.getByText('Você ainda não participa de nenhum clube.')).toBeVisible();
  await customer.getByRole('button', { name: 'Sair deste celular' }).click();
  await audit(customer, 'cliente-sair');
  await customer.getByRole('dialog').getByRole('button', { name: 'Sair', exact: true }).click();
  await expect(customer.getByText('Não há cartões neste celular.')).toBeVisible();
  await customer.context().close();
  customer = next;
  await owner.goto(`${ADMIN}/configuracoes`);
});

test('pausar bloqueia novas entradas e preserva o cartão de quem já participa', async ({ browser }) => {
  await owner.getByRole('button', { name: 'Pausar página' }).click();
  await expect(owner.getByText('Pausada.')).toBeVisible();
  const visitor = await mobile(browser);
  await visitor.goto(link);
  await expect(visitor.getByRole('heading', { name: 'Este clube não está disponível' })).toBeVisible();
  await audit(visitor, 'cliente-indisponivel');
  await visitor.context().close();
  await customer.goto(`${CARD}/cartoes`);
  await customer.getByRole('link', { name: /^Barbearia Exemplo/ }).click();
  await expect(customer.getByRole('heading', { name: 'Histórico' })).toBeVisible();
});

test('sem rede, o cliente vê o aviso de desatualizado', async () => {
  await customer.context().setOffline(true);
  await expect(customer.getByText('Você está sem internet.')).toBeVisible();
  await customer.context().setOffline(false);
  await expect(customer.getByText('Você está sem internet.')).toBeHidden();
});
