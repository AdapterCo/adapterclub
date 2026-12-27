import { loadEnv } from '@club/config';
import { Db } from '@club/db';
import { createApp } from './app.ts';

const env = loadEnv();
const { app, log } = await createApp(env);
await app.listen(env.API_PORT);
log.info({ port: env.API_PORT, env: env.APP_ENV }, 'API pronta');

process.once('beforeExit', () => void app.get(Db).close());
