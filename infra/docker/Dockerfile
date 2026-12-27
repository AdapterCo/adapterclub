# Construído no CI. Validar em staging.
FROM node:24-slim AS os
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*

FROM os AS base
RUN npm install -g pnpm@10.13.1
WORKDIR /repo

FROM base AS source
COPY . .
RUN pnpm install --frozen-lockfile

# As imagens que rodam não levam npm, pnpm nem yarn: não são usados e trazem as próprias falhas.
FROM os AS migrate
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn* /opt/yarn*
WORKDIR /repo
COPY --from=source /repo .
USER node
# Outros comandos: node --run db:seed, node --run platform:admin -- pessoa@empresa.com
CMD ["node", "--run", "db:migrate"]

FROM source AS build-node
RUN pnpm --filter @club/api --filter @club/worker build \
  && pnpm --filter @club/api deploy --prod --legacy /out/api \
  && pnpm --filter @club/worker deploy --prod --legacy /out/worker \
  && cp -r apps/api/dist /out/api/ && cp -r apps/worker/dist /out/worker/

FROM source AS build-next
# Entra no bundle do navegador: uma imagem por ambiente.
ARG NEXT_PUBLIC_API_URL
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL NEXT_OUTPUT=standalone NEXT_TELEMETRY_DISABLED=1
RUN test -n "$NEXT_PUBLIC_API_URL" && pnpm --filter @club/admin --filter @club/card build

FROM node:24-slim AS runtime
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn* /opt/yarn*
ENV NODE_ENV=production
WORKDIR /app

FROM runtime AS api
COPY --from=build-node /out/api .
RUN mkdir -p /data/files && chown node:node /data/files
USER node
EXPOSE 4000
HEALTHCHECK --interval=15s --start-period=20s CMD ["node", "-e", "fetch('http://127.0.0.1:4000/v1/health/ready').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "dist/main.js"]

FROM runtime AS worker
COPY --from=build-node /out/worker .
USER node
# Sem nenhuma rotina concluída em 2 minutos, o container fica unhealthy.
HEALTHCHECK --interval=30s --start-period=60s CMD ["node", "-e", "const s=require('fs').statSync(require('path').join(require('os').tmpdir(),'club-worker-alive'));process.exit(Date.now()-s.mtimeMs<120000?0:1)"]
CMD ["node", "dist/main.js"]

FROM runtime AS next-runtime
ENV HOSTNAME=0.0.0.0 PORT=3000
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --start-period=20s CMD ["node", "-e", "fetch('http://127.0.0.1:3000/icon.svg').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]

FROM next-runtime AS admin
COPY --from=build-next /repo/apps/admin/.next/standalone .
COPY --from=build-next /repo/apps/admin/.next/static apps/admin/.next/static
CMD ["node", "apps/admin/server.js"]

FROM next-runtime AS card
COPY --from=build-next /repo/apps/card/.next/standalone .
COPY --from=build-next /repo/apps/card/.next/static apps/card/.next/static
CMD ["node", "apps/card/server.js"]
