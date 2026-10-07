FROM node:20-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig.json ./
COPY .github/tgserver-zero-project-map.json ./.github/tgserver-zero-project-map.json
COPY src ./src
RUN npm run build
CMD ["node", "dist/api/server.js"]
