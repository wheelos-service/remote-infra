FROM node:22-alpine AS build
WORKDIR /repo
COPY packages/teleop-shared/package*.json packages/teleop-shared/
RUN --mount=type=cache,id=teleop-npm,target=/root/.npm,sharing=locked \
    npm ci --prefix packages/teleop-shared --prefer-offline --no-audit
COPY frontend/package*.json frontend/
RUN --mount=type=cache,id=teleop-npm,target=/root/.npm,sharing=locked \
    npm ci --prefix frontend --prefer-offline --no-audit
COPY packages/teleop-shared/ packages/teleop-shared/
COPY frontend/ frontend/
RUN npm --prefix frontend run build

FROM nginx:stable-alpine
COPY frontend/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /repo/frontend/dist/ /usr/share/nginx/html/
EXPOSE 80
