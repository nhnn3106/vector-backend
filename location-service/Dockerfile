# Build stage: cai full deps (co devDeps) de build
FROM node:20-alpine AS builder
WORKDIR /app
COPY package*.json ./
# Registry npm hay ETIMEDOUT giua chung khi build o day (thay doi tuy goi,
# khong phai loi mang thuc su cua may) - tang retry/timeout de vuot qua nhung
# lan nghen mang tam thoi thay vi fail ngay.
RUN npm ci --fetch-retries=5 --fetch-retry-mintimeout=20000 --fetch-retry-maxtimeout=120000
COPY . .
RUN npm run build

# Deps stage: chi deps production, tach rieng de khong keo devDeps vao runtime
FROM node:20-alpine AS deps
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --fetch-retries=5 --fetch-retry-mintimeout=20000 --fetch-retry-maxtimeout=120000

# Run stage
FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=deps /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY package.json ./
USER node
EXPOSE 8085
CMD ["node", "dist/main"]
