FROM node:24-bookworm-slim AS build
WORKDIR /srv
COPY . .
RUN npm ci --include=dev && npm run build
FROM nginx:alpine AS web
COPY --from=build /srv/apps/customer/dist /sites/customer
COPY --from=build /srv/apps/admin/dist /sites/admin
COPY --from=build /srv/apps/staff/dist /sites/staff
COPY deployment/nginx.conf /etc/nginx/conf.d/default.conf
FROM build AS api
ENV NODE_ENV=production
USER node
CMD ["npm","start"]
