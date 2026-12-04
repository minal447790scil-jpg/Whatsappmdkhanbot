FROM node:20-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    chromium fonts-liberation libnss3 libatk-bridge2.0-0 libatk1.0-0 \
    libgtk-3-0 libasound2 libxshmfence1 libgbm1 libdrm2 libxkbcommon0 \
    libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libcups2 libpango-1.0-0 \
    libcairo2 ca-certificates python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

ENV PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=true \
    PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium

WORKDIR /app
COPY status-web/package.json ./
RUN npm install --omit=dev
COPY status-web/ ./
CMD ["node", "index.js"]
