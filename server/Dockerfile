FROM node:24-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
ENV NODE_ENV=production PORT=8787 MONGODB_DB=bookmarked
EXPOSE 8787
# Provide MONGODB_URI at runtime: docker run -e MONGODB_URI=... bookmarked-server
CMD ["node", "--experimental-strip-types", "--no-warnings", "src/index.ts"]
