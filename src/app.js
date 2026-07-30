const express = require('express');
const swaggerUi = require('swagger-ui-express');
const swaggerJsdoc = require('swagger-jsdoc');

const helloRouter = require('./routes/hello');
const healthRouter = require('./routes/health');
const expensiveRouter = require('./routes/expensive');
const metricsRouter = require('./routes/metrics');
const configRouter = require('./routes/config');
const rateLimiter = require('./middleware/rateLimiter');
const errorHandler = require('./middleware/errorHandler');

const app = express();

// Trust proxy header configuration for accurate client IPs behind load balancers
app.set('trust proxy', true);

// Body parser middleware
app.use(express.json());

// Configure Swagger OpenAPI documentation options
const swaggerOptions = {
  definition: {
    openapi: '3.0.0',
    info: {
      title: 'Distributed Rate Limiter API Documentation',
      version: '1.0.0',
      description: 'API specifications for the Distributed Rate Limiter service, detailing routes, request limits, response headers, and custom error formats.',
    },
    servers: [
      {
        url: 'http://localhost:3000',
        description: 'Express Instance A',
      },
      {
        url: 'http://localhost:3001',
        description: 'Express Instance B',
      },
    ],
    components: {
      responses: {
        RateLimited: {
          description: 'Too Many Requests - Rate limit exceeded.',
          headers: {
            'Retry-After': {
              schema: {
                type: 'string',
              },
              description: 'The number of seconds to wait before retrying.',
            },
            'X-RateLimit-Limit': {
              schema: {
                type: 'integer',
              },
              description: 'The maximum number of requests allowed in the active window.',
            },
            'X-RateLimit-Remaining': {
              schema: {
                type: 'integer',
              },
              description: 'The number of remaining requests in the active window (always 0 when limited).',
            },
          },
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  error: {
                    type: 'string',
                    example: 'Too Many Requests',
                  },
                  limit: {
                    type: 'integer',
                    example: 5,
                  },
                  retryAfter: {
                    type: 'string',
                    example: '60 seconds',
                  },
                },
              },
            },
          },
        },
      },
    },
  },
  apis: ['./src/routes/*.js'],
};

const swaggerDocs = swaggerJsdoc(swaggerOptions);
app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerDocs));

// Mount config router (bypasses global rate limiter for admin updates)
app.use('/', configRouter);

// Apply rate limiter globally to all other incoming requests
app.use(rateLimiter);

// Routes
app.use('/', helloRouter);
app.use('/', healthRouter);
app.use('/', expensiveRouter);
app.use('/', metricsRouter);

// Centralized error handler registered after all routes
app.use(errorHandler);

module.exports = app;
