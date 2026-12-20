# Stage 1: Build production bundle
FROM node:22-alpine AS build

WORKDIR /app

# Copy dependency manifests and install clean dependencies
COPY package*.json ./
RUN npm ci

# Copy source code and build
COPY . .
RUN npm run build

# Stage 2: Serve static bundle + /api/image-search with zero-dependency Node 22 Alpine
FROM node:22-alpine

LABEL org.opencontainers.image.source="https://github.com/OwlSoda/RETCON-3x3"
LABEL org.opencontainers.image.description="Minimalist, high-performance 3x3 grid and moodboard creator"
LABEL org.opencontainers.image.licenses="MIT"

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=80
ENV HOST=0.0.0.0

# Copy compiled assets and zero-dependency Node server scripts
COPY --from=build /app/dist ./dist
COPY server/*.mjs ./server/

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1/health > /dev/null || exit 1

CMD ["node", "server/index.mjs"]
