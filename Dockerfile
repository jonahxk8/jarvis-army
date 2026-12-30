FROM node:22-bookworm-slim

# espeak-ng: tiny robotic TTS fallback for the own speaking
# engine. curl: build-time Piper/voice download only.
RUN apt-get update && apt-get install -y --no-install-recommends \
      python3 make g++ ca-certificates curl espeak-ng \
      && rm -rf /var/lib/apt/lists/*

# --- Own speaking engine: Piper local neural TTS (v3.13.0) ---
# Pinned rhasspy/piper binary (MIT) + en_US-libritts-high
# (131MB, pristine quality) + en_US-libritts_r-medium (75MB,
# balanced/fast) — 904 speakers each, curated subset assigned.
# Downloaded at BUILD time so boot never depends on
# GitHub/HuggingFace being up. Image cost ~240MB. If the
# download fails the build still succeeds and bots fall back
# to eSpeak/Google at runtime. SKIP_PIPER=1 skips entirely.
ARG SKIP_PIPER=
ARG TARGETARCH
RUN if [ -z "$SKIP_PIPER" ]; then \
      mkdir -p /opt/piper/voices; \
      case "$TARGETARCH" in \
        arm64) PIPER_ARCH=aarch64 ;; \
        *) PIPER_ARCH=x86_64 ;; \
      esac; \
      curl -fsSL -o /tmp/piper.tar.gz \
        "https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_linux_${PIPER_ARCH}.tar.gz" \
      && if [ "$PIPER_ARCH" = "x86_64" ]; then \
           echo "a50cb45f355b7af1f6d758c1b360717877ba0a398cc8cbe6d2a7a3a26e225992  /tmp/piper.tar.gz" | sha256sum -c -; \
         fi \
      && tar -xzf /tmp/piper.tar.gz -C /opt/piper --strip-components=1 \
      && rm -f /tmp/piper.tar.gz /opt/piper/libtashkeel_model.ort \
      && curl -fsSL -o /opt/piper/voices/en_US-libritts_r-medium.onnx \
        "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_US/libritts_r/medium/en_US-libritts_r-medium.onnx" \
      && echo "10bb85e071d616fcf4071f369f1799d0491492ab3c5d552ec19fb548fac13195  /opt/piper/voices/en_US-libritts_r-medium.onnx" | sha256sum -c - \
      && curl -fsSL -o /opt/piper/voices/en_US-libritts_r-medium.onnx.json \
        "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_US/libritts_r/medium/en_US-libritts_r-medium.onnx.json" \
      && echo "b471dc60d2d8335e819c393d196d6fbf792817f40051257b269878505bc9afb3  /opt/piper/voices/en_US-libritts_r-medium.onnx.json" | sha256sum -c - \
      && curl -fsSL -o /opt/piper/voices/en_US-libritts-high.onnx \
        "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_US/libritts/high/en_US-libritts-high.onnx" \
      && echo "9127a559e11603f10b366d1a20ac7426826081dbc521de4c2420c57728d73f0f  /opt/piper/voices/en_US-libritts-high.onnx" | sha256sum -c - \
      && curl -fsSL -o /opt/piper/voices/en_US-libritts-high.onnx.json \
        "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_US/libritts/high/en_US-libritts-high.onnx.json" \
      && echo "2efdc6d7f954588b8180132cbd9b8001933fdd00932c92bc92fd0d2028a9eb3d  /opt/piper/voices/en_US-libritts-high.onnx.json" | sha256sum -c - \
      && chmod +x /opt/piper/piper \
      && echo "yo, own speaking engine ready" | /opt/piper/piper \
           --model /opt/piper/voices/en_US-libritts-high.onnx \
           --speaker 153 --output_file /tmp/piper-smoke.wav --quiet \
      && test -s /tmp/piper-smoke.wav && rm -f /tmp/piper-smoke.wav \
      && echo "piper speaking engine installed" \
      || echo "WARNING: piper install failed - eSpeak/Google fallback at runtime"; \
    fi
ENV PIPER_BIN=/opt/piper/piper PIPER_VOICES_DIR=/opt/piper/voices

WORKDIR /app
COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci --omit=dev --no-audit --no-fund; \
      else npm install --omit=dev --no-audit --no-fund; fi

COPY . .

ENV NODE_ENV=production DATA_DIR=/data PORT=8080
RUN mkdir -p /data && useradd -m -u 10001 app && chown -R app:app /app /data
USER app
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=90s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/index.js"]
