# Fermata Verify: the scores site, the read-only API and the MCP server, in one process, over one
# publication root. No secrets: everything it serves is public data.
#
#   docker build -t fermata-verify .                                  # data/published (real runs)
#   docker build -t fermata-verify-sample --build-arg PUBLICATION=data/sample .
#   docker run -p 8787:8787 fermata-verify
FROM node:22-slim

RUN corepack enable
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY api/package.json api/
COPY site/package.json site/
RUN pnpm install --frozen-lockfile --prod --filter @fermata-verify/api --filter @fermata-verify/site

COPY api/src api/src
COPY site/src site/src
COPY site/assets site/assets
COPY docs/METHODOLOGY.md docs/PROTOCOL.md docs/LIMITATIONS.md docs/DISPUTES.md docs/ANCHOR.md docs/
COPY data/notary.json data/

ARG PUBLICATION=data/published
COPY ${PUBLICATION} /app/publication
ENV FERMATA_DATA=/app/publication NODE_ENV=production PORT=8787
RUN node site/src/build.ts --data /app/publication --out site/dist

USER node
EXPOSE 8787
CMD ["node", "api/src/server.ts"]
