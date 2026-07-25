const crypto = require('crypto');

/**
 * Generates a short, unique 6-character hex string to represent a request.
 * 
 * @returns {string} 6-character hexadecimal string
 */
function generateRequestId() {
  return crypto.randomBytes(3).toString('hex');
}

module.exports = {
  generateRequestId,
};
