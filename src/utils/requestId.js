const crypto = require('crypto');

/**
 * Generates a high-entropy UUID to serve as a correlation ID.
 * 
 * @returns {string} UUID string
 */
function generateRequestId() {
  return crypto.randomUUID();
}

module.exports = {
  generateRequestId,
};

