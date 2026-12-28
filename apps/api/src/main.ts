import { loadEnv } from '@club/config';
import { Db } from '@club/db';
import { Messenger } from './adapters.ts';
import { createApp } from './app.ts';
import { SmtpMessenger } from './email.ts';

const env = loadEnv();
const { app, log } = await createApp(env);
await app.listen(env.API_PORT);
log.info({ port: env.API_PORT, env: env.APP_ENV }, 'API pronta');

const messenger = app.get(Messenger);
// Não segura a subida: sem e-mail, só a recuperação de senha para.
if (messenger instanceof SmtpMessenger) void messenger.check().then((ready) => ready && log.info('servidor de e-mail pronto'));

process.once('beforeExit', () => void app.get(Db).close());
