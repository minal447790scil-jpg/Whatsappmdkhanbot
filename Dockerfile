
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
# Status Saver: puppeteer ka apna matched Chrome use hoga.
# System Chromium (Debian wala purana) puppeteer 24 ke saath match
# nahi karta tha — page READY ke kuch minute baad jawab dena band
# kar deta tha (probe timeout). Matched Chrome hi sahi jora hai.

WORKDIR /app

# Install Node dependencies
COPY package*.json ./
RUN npm install --omit=dev
# Puppeteer ka matched Chrome wazeh taur par install karo — npm layer
# cache ho jaye to postinstall dobara nahi chalta aur Chrome gum rehta hai
RUN rm -rf /root/.cache/puppeteer && ./node_modules/.bin/puppeteer browsers install chrome

# Copy bot files
COPY . .

CMD ["npm", "start"]
