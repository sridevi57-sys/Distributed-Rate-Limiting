const express = require('express');
const swaggerUi = require('swagger-ui-express');
const swaggerJsdoc = require('swagger-jsdoc');

const helloRouter = require('./routes/hello');
const healthRouter = require('./routes/health');
const expensiveRouter = require('./routes/expensive');
const metricsRouter = require('./routes/metrics');
const configRouter = require('./routes/config');
const adminRouter = require('./routes/admin');
const rateLimiter = require('./middleware/rateLimiter');
const errorHandler = require('./middleware/errorHandler');

const app = express();

// Trust proxy header configuration for accurate client IPs behind load balancers
app.set('trust proxy', Number(process.env.TRUST_PROXY_HOPS || 0));

// Body parser middleware
app.use(express.json());
app.use((req, res, next) => {
  const origin = process.env.FRONTEND_ORIGIN || 'http://localhost:5173';
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-API-Key');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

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
      headers: {
        'X-Correlation-ID': {
          schema: {
            type: 'string',
          },
          description: 'Unique request correlation ID used for distributed tracing across services.',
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
        'Retry-After': {
          schema: {
            type: 'integer',
          },
          description: 'The number of seconds the client must wait before making another request.',
        },
      },
      responses: {
        RateLimited: {
          description: 'Too Many Requests - Rate limit exceeded.',
          headers: {
            'X-Correlation-ID': {
              $ref: '#/components/headers/X-Correlation-ID',
            },
            'Retry-After': {
              $ref: '#/components/headers/Retry-After',
            },
            'X-RateLimit-Limit': {
              $ref: '#/components/headers/X-RateLimit-Limit',
            },
            'X-RateLimit-Remaining': {
              $ref: '#/components/headers/X-RateLimit-Remaining',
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
        ValidationError: {
          description: 'Bad Request - Validation error in parameters or body.',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  error: {
                    type: 'string',
                    example: 'Validation Error',
                  },
                  details: {
                    type: 'array',
                    items: {
                      type: 'string',
                    },
                    example: ['limit: limit must be greater than 0', 'window: window must be an integer'],
                  },
                },
              },
            },
          },
        },
        ServiceUnavailable: {
          description: 'Service Unavailable - Centralized state store (Redis) is down. Fail-Closed mode engaged.',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  error: {
                    type: 'string',
                    example: 'Service Unavailable',
                  },
                  message: {
                    type: 'string',
                    example: 'Rate limiting service is temporarily unavailable',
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
app.use('/api/admin', adminRouter);
app.get('/health/live', (req,res)=>res.json({status:'UP',instance:process.env.INSTANCE_NAME || 'A'}));
app.get('/health/ready', async (req,res)=>{
  try {
    await Promise.all([require('./config/redis').ping(),require('./db').pool.query('SELECT 1')]);
    const history=require('./services/HistoryQueue').status();
    res.status(history.pending<history.capacity?200:503).json({status:history.pending<history.capacity?'ready':'backpressure',instance:process.env.INSTANCE_NAME || 'A',history});
  } catch (_) { res.status(503).json({status:'unavailable',instance:process.env.INSTANCE_NAME || 'A'}); }
});
app.use('/', healthRouter);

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
