# unknot 실행 이미지. 하나의 이미지를 명령만 바꿔 web·worker·migrate로 쓴다.
# 인프라설계서 05 기술 스펙 3장.

FROM node:24-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable
WORKDIR /app

FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile

FROM base AS build
ARG BUILD_ID=local
ENV BUILD_ID=$BUILD_ID NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN pnpm build && node scripts/build-server.mjs

FROM node:24-slim AS runtime
ARG BUILD_ID=local
ENV NODE_ENV=production BUILD_ID=$BUILD_ID HOSTNAME=0.0.0.0 PORT=3000 NEXT_TELEMETRY_DISABLED=1
WORKDIR /app
# 기반 이미지의 보안 갱신을 받고, 실행에 쓰지 않는 npm·corepack·yarn을 지운다(취약점 검사 대상과 공격 면을 줄인다).
RUN apt-get update && apt-get upgrade -y --no-install-recommends && rm -rf /var/lib/apt/lists/* \
 && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn-*
RUN groupadd --system --gid 1001 unknot && useradd --system --uid 1001 --gid unknot unknot
COPY --from=build --chown=unknot:unknot /app/.next/standalone ./
COPY --from=build --chown=unknot:unknot /app/.next/static ./.next/static
COPY --from=build --chown=unknot:unknot /app/public ./public
COPY --from=build --chown=unknot:unknot /app/dist ./dist
COPY --from=build --chown=unknot:unknot /app/drizzle ./drizzle
# 빌드 때 복사된 .env 기본값을 남기지 않는다. 값은 실행할 때 준다.
RUN rm -f .env .env.production
USER unknot
EXPOSE 3000
CMD ["node", "server.js"]
