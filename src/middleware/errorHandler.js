/**
 * Centralized error handling middleware.
 * Formats errors and logs them in a structured way.
 * 
 * @param {Error} err Express error object
 * @param {Express.Request} req Express request object
 * @param {Express.Response} res Express response object
 * @param {Express.NextFunction} next Express next function
 */
function errorHandler(err, req, res, next) {
  const instance = process.env.INSTANCE_NAME || 'Unknown';
  const requestId = req.requestId || 'N/A';
  const timestamp = new Date().toISOString();

  // Log the complete error stack trace to the console
  console.error(`[${timestamp}] [${instance}] [Request ID: ${requestId}] Error: ${err.message}`);
  if (err.stack) {
    console.error(err.stack);
  }

  const statusCode = err.status || err.statusCode || 500;
  
  res.status(statusCode).json({
    error: {
      message: statusCode === 500 ? 'Internal Server Error' : err.message,
      requestId: requestId,
      status: statusCode,
    }
  });
}

module.exports = errorHandler;
