# Pre-baked Linux runner for Graft's real-Chrome CI lane: Node, pnpm, xvfb, every shared library
# Chrome for Testing needs, and that exact Chrome build. Pulling it replaces the apt-get and
# browser-download steps in ci.yml (~60-90 s per shard) with one image pull.
#
# Build it from .github/ci-image so this Dockerfile has the deb.deps list beside it:
#   docker build -t ghcr.io/gillasg/graft-ci:chrome-157.0.8103.78 .
# The ci-image workflow publishes it from main; ci.yml keeps its ubuntu-latest path so a PR that
# lands before the first publish is still green.
FROM node:22.19.0-bookworm

SHELL ["/bin/bash", "-c"]
ENV DEBIAN_FRONTEND=noninteractive

COPY deb.deps /tmp/deb.deps

# The same packages as Chrome's own deb.deps, named without version pins (Debian 12 carries them
# all), plus xvfb to run Chrome headless and the tools the workflow steps use themselves.
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    fonts-liberation \
    git \
    jq \
    libasound2 \
    libatk-bridge2.0-0 \
    libatk1.0-0 \
    libatspi2.0-0 \
    libcairo2 \
    libcups2 \
    libcurl3-gnutls \
    libdbus-1-3 \
    libexpat1 \
    libgbm1 \
    libglib2.0-0 \
    libgtk-3-0 \
    libnspr4 \
    libnss3 \
    libpango-1.0-0 \
    libudev1 \
    libvulkan1 \
    libx11-6 \
    libxcb1 \
    libxcomposite1 \
    libxdamage1 \
    libxext6 \
    libxfixes3 \
    libxkbcommon0 \
    libxrandr2 \
    unzip \
    wget \
    xdg-utils \
    xvfb \
  && rm -rf /var/lib/apt/lists/* /tmp/deb.deps

RUN npm install --global pnpm@11.4.0

ENV CHROME_VERSION=157.0.8103.78
RUN mkdir -p /opt/chrome-for-testing \
  && curl -fsSL "https://storage.googleapis.com/chrome-for-testing-public/${CHROME_VERSION}/linux64/chrome-linux64.zip" -o /tmp/chrome.zip \
  && unzip -q /tmp/chrome.zip -d /opt/chrome-for-testing \
  && rm -f /tmp/chrome.zip \
  && chmod +x /opt/chrome-for-testing/chrome-linux64/chrome

ENV CHROME_PATH=/opt/chrome-for-testing/chrome-linux64/chrome

WORKDIR /__w
