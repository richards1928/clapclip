FROM node:20-slim

# Install system dependencies: ffmpeg, python3, curl, ca-certificates
RUN apt-get update && \
    apt-get install -y --no-install-recommends ffmpeg python3 curl ca-certificates && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Copy package files and install production dependencies
COPY package*.json ./
RUN npm ci --omit=dev

# Download latest Linux yt-dlp binary at build time to bin/yt-dlp and make executable
RUN mkdir -p bin && \
    curl -L https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o bin/yt-dlp && \
    chmod +x bin/yt-dlp

# Copy application source code
COPY server ./server
COPY src ./src
COPY scripts ./scripts

# Create data and temp directories with ownership for non-root node user
RUN mkdir -p data temp && \
    chown -R node:node /app

# Run as non-root user
USER node

# Environment defaults
ENV NODE_ENV=production
ENV DATA_DIR=/app/data

EXPOSE $PORT

# Start with npm start
CMD ["npm", "start"]
