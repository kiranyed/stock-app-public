# syntax=docker/dockerfile:1
FROM node:22-bookworm-slim AS build
WORKDIR /app

COPY package*.json ./
RUN npm ci
COPY src ./src
COPY db ./db
COPY util/buildForProd.sh ./util/buildForProd.sh
COPY tsconfig.json eslint.config.js ./
COPY src/public/react/stock-app-frontend/package*.json ./src/public/react/stock-app-frontend/
RUN npm --prefix src/public/react/stock-app-frontend ci
COPY src/public/react/stock-app-frontend ./src/public/react/stock-app-frontend
RUN npm run build
RUN npx tsc --ignoreConfig db/liquibase.ts --outDir build/db --target ES2020 --module commonjs --moduleResolution node --ignoreDeprecations 6.0 --esModuleInterop --skipLibCheck

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app

RUN apt-get update \
	&& apt-get install -y --no-install-recommends ca-certificates curl openjdk-17-jre-headless \
	&& rm -rf /var/lib/apt/lists/*

COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/build ./build
COPY db ./db
COPY --from=build /app/node_modules/node-liquibase/dist/liquibase ./node_modules/node-liquibase/dist/liquibase
RUN curl -fsSL https://repo.maven.apache.org/maven2/com/mysql/mysql-connector-j/8.0.33/mysql-connector-j-8.0.33.jar -o db/mysql-connector-j-8.0.33.jar

EXPOSE 3001
CMD ["node", "build/startup/start.js"]
