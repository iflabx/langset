FROM public.ecr.aws/docker/library/node@sha256:9b741b28148b0195d62fa456ed84dd6c953c1f17a3761f3e6e6797a754d9edff AS workspace
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/
COPY apps/worker/package.json ./apps/worker/
COPY packages/application/package.json ./packages/application/
COPY packages/contracts/package.json ./packages/contracts/
COPY packages/domain/package.json ./packages/domain/
COPY packages/infrastructure/package.json ./packages/infrastructure/
COPY packages/shared/package.json ./packages/shared/

FROM workspace AS build
RUN npm ci
COPY . .
RUN npm run build

FROM workspace AS runtime-dependencies
RUN npm ci --omit=dev --ignore-scripts --include-workspace-root \
    --workspace @langset/api --workspace @langset/worker \
    && npm cache clean --force

FROM public.ecr.aws/docker/library/node@sha256:9b741b28148b0195d62fa456ed84dd6c953c1f17a3761f3e6e6797a754d9edff AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=runtime-dependencies /app ./
COPY --from=build /app/dist/server ./dist/server
COPY --from=build /app/dist/web ./dist/web
USER node
EXPOSE 3000
CMD ["node", "dist/server/apps/api/src/main.js"]
