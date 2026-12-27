import { defineConfig } from 'prisma/config';

// MIGRATION_DATABASE_URL é o dono do banco; DATABASE_URL (runtime) é o papel restrito por RLS.
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: {
    url: process.env.MIGRATION_DATABASE_URL ?? 'postgresql://unset@localhost/unset',
    ...(process.env.SHADOW_DATABASE_URL && { shadowDatabaseUrl: process.env.SHADOW_DATABASE_URL }),
  },
});
