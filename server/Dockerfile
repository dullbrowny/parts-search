# server/Dockerfile
FROM node:20-alpine
WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY server ./server
COPY scripts ./scripts

ENV NODE_ENV=production
ENV PORT=8787
EXPOSE 8787

CMD ["node", "server/ai-server.mjs"]

