FROM node:26-trixie-slim AS local
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
ENV PORT=3000 INTERNAL_PORT=3001
CMD ["node", "--watch", "src/main.ts"]

FROM node:26-trixie-slim AS prod
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
USER node
ENV NODE_ENV=production PORT=3000 INTERNAL_PORT=3001
EXPOSE 3000
CMD ["node", "src/main.ts"]
