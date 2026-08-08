FROM node:20-alpine
WORKDIR /app
COPY node_modules ./node_modules
COPY dist ./dist
COPY .env ./
EXPOSE 8080
CMD ["node", "dist/main.js"]
