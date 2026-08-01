FROM node:20-alpine

# Set working directory
WORKDIR /usr/src/app

# Copy dependency definitions with correct ownership
COPY --chown=node:node package*.json ./

# Install only production dependencies
RUN npm ci --only=production

# Copy source code with correct ownership
COPY --chown=node:node . .

# Expose server port
EXPOSE 3000

# Use non-privileged user 'node'
USER node

# Start application
CMD [ "npm", "start" ]
