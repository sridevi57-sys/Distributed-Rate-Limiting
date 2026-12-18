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
  const requestId = req.correlationId || 'N/A';
  const timestamp = new Date().toISOString();

  console.error(JSON.stringify({ timestamp, instance, requestId, error: err.name || 'Error' }));

  const statusCode = err.status || err.statusCode || 500;
  
  if (res.headersSent) return next(err);
  res.status(statusCode).json({
    error: {
      message: statusCode === 500 ? 'Internal Server Error' : err.message,
      requestId: requestId,
      status: statusCode,
    }
  });
}

module.exports = errorHandler;
