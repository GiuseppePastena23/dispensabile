# Fase 1: frontend compilato, poi server Node con il solo necessario
FROM node:24-alpine AS web
WORKDIR /web
COPY web/package.json web/package-lock.json* ./
RUN npm install
COPY web/ ./
RUN npm run build

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY server/package.json server/package-lock.json* ./
RUN npm install --omit=dev
COPY server/src ./src
COPY --from=web /web/dist ./public
EXPOSE 3000
CMD ["node", "src/index.js"]
