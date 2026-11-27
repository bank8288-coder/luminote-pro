FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY server ./server
COPY public ./public
ENV NODE_ENV=production
ENV PORT=3456
ENV DB_PATH=/app/data/luminote.db
VOLUME ["/app/data"]
EXPOSE 3456
CMD ["node", "server/index.js"]
