FROM oven/bun:1.4 AS local
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY tsconfig.json ./
COPY src ./src
ENV PORT=3000 INTERNAL_PORT=3001
EXPOSE 3000
CMD ["bun", "--watch", "src/main.ts"]

FROM oven/bun:1.4-slim AS prod
WORKDIR /app
RUN groupadd -r app && useradd -r -g app app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production && chown -R app:app /app
COPY --chown=app:app src ./src
USER app
ENV NODE_ENV=production PORT=3000 INTERNAL_PORT=3001
EXPOSE 3000
CMD ["bun", "src/main.ts"]
