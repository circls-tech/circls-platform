# Build from the monorepo root, not from apps/consumer:
#   docker build -f apps/consumer/Dockerfile -t circls-consumer .
# Coolify: build pack = Dockerfile · base directory = repo root · Dockerfile = apps/consumer/Dockerfile · port 3003.

FROM node:24-alpine AS base
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
RUN corepack enable && corepack prepare pnpm@9.12.0 --activate
WORKDIR /repo

FROM base AS deps
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json ./
# Dependency patches listed under "pnpm.patchedDependencies" in the root
# package.json. The frozen install fails if they're missing.
COPY patches ./patches
COPY apps/consumer/package.json apps/consumer/package.json
# --prod=false forces devDependencies (typescript, next build tools, etc.) to
# install even if the platform injects NODE_ENV=production at build time.
RUN pnpm install --frozen-lockfile --prod=false --filter @circls/consumer...

FROM deps AS build
COPY apps/consumer ./apps/consumer
RUN pnpm --filter @circls/consumer build

FROM node:24-alpine AS runtime
ENV NODE_ENV=production
ENV PORT=3003
ENV HOSTNAME=0.0.0.0
WORKDIR /repo

# Next.js standalone output for a monorepo preserves the workspace layout:
#   .next/standalone/
#     apps/consumer/server.js          ← entry point
#     apps/consumer/.next/server/      ← server bundles
#     apps/consumer/node_modules/      ← app-scoped runtime deps
#     node_modules/                    ← root-level runtime deps
COPY --from=build /repo/apps/consumer/.next/standalone ./

# Static assets must be copied manually — they are not included in standalone.
COPY --from=build /repo/apps/consumer/.next/static ./apps/consumer/.next/static

# Static public assets (sport card images, etc.) are also excluded from
# standalone output and must be copied in, same as .next/static above.
COPY --from=build /repo/apps/consumer/public ./apps/consumer/public

# Next writes its fetch cache here as the unprivileged user; without the folder
# every cached read logs EACCES and is fetched again after a restart.
RUN mkdir -p apps/consumer/.next/cache && chown node:node apps/consumer/.next/cache

USER node
EXPOSE 3003
CMD ["node", "apps/consumer/server.js"]
