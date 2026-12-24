FROM node:22-bookworm-slim AS build
WORKDIR /app
# Typst and the resume fonts, each pinned by its sha256
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl xz-utils \
  && rm -rf /var/lib/apt/lists/*
COPY ops/fetch-render-tools.sh ops/
RUN sh ops/fetch-render-tools.sh /opt/render-tools
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --no-audit --no-fund
COPY tsconfig.base.json ./
COPY packages packages
COPY apps apps
RUN npm run build && npm prune --omit=dev --no-audit --no-fund

FROM node:22-bookworm-slim
ENV NODE_ENV=production
# fonts with the metrics of Calibri, Arial and Times New Roman, which the resume template does not use (it
# has its own, above), and pdftotext
RUN apt-get update \
  && apt-get install -y --no-install-recommends fonts-crosextra-carlito fonts-liberation2 poppler-utils \
  && rm -rf /var/lib/apt/lists/*
COPY --from=build /opt/render-tools /opt/render-tools
RUN /opt/render-tools/typst --version | grep -q '^typst 0.15.1 '
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/packages/shared/package.json packages/shared/
COPY --from=build /app/packages/shared/dist packages/shared/dist
COPY --from=build /app/apps/api/package.json apps/api/
# versions that differ from the ones in the root folder
COPY --from=build /app/apps/api/node_modules apps/api/node_modules
COPY --from=build /app/apps/api/dist apps/api/dist
COPY --from=build /app/apps/api/drizzle apps/api/drizzle
COPY --from=build /app/apps/api/templates apps/api/templates
COPY --from=build /app/apps/web/dist apps/web/dist
USER node
EXPOSE 3000
CMD ["node", "apps/api/dist/main.js"]
