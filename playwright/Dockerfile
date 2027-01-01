# Keep this version the same as "playwright" in package.json, or the browser won't be found.
FROM mcr.microsoft.com/playwright:v1.66.1-noble

WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY server.js ./

USER pwuser
CMD ["node", "server.js"]
