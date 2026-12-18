
FROM node:20-bookworm

# System dependencies
RUN apt-get update && apt-get install -y \
    ffmpeg \
    python3 \
    python3-pip \
    python3-venv \
    python-is-python3 \
    curl \
    ca-certificates \
    chromium \
    fonts-liberation \
    libnss3 \
    libatk-bridge2.0-0 \
    libatk1.0-0 \
    libgtk-3-0 \
    libasound2 \
    libxshmfence1 \
    libgbm1 \
    libdrm2 \
    libxkbcommon0 \
    libxcomposite1 \
    libxdamage1 \
    libxfixes3 \
    libxrandr2 \
    libcups2 \
    libpango-1.0-0 \
    libcairo2 \
    && rm -rf /var/lib/apt/lists/*

# Install Deno
RUN curl -fsSL https://deno.land/install.sh | sh \
    && ln -s /root/.deno/bin/deno /usr/local/bin/deno

# Python virtual environment
RUN python3 -m venv /opt/instagram-venv

# Install parth-dl
RUN /opt/instagram-venv/bin/pip install --no-cache-dir --upgrade pip \
    && /opt/instagram-venv/bin/pip install --no-cache-dir "parth-dl==1.2.1"

# Environment
ENV PATH="/opt/instagram-venv/bin:/root/.deno/bin:${PATH}"
ENV PYTHONUNBUFFERED=1
# Status Saver ka Chromium system wala use hoga, puppeteer apna na utare.
# (2026-12-18 test: puppeteer ka matched Chrome 146 + library main branch
# page ko READY ke 2 minute baad freeze kar deta tha, status capture band.
# System Chromium + npm 1.34.8 wala jora hi status capture karta raha hai.)

ENV PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=true \
    PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium

WORKDIR /app

# Install Node dependencies
COPY package*.json ./
RUN npm install --omit=dev

# Copy bot files
COPY . .

CMD ["npm", "start"]
