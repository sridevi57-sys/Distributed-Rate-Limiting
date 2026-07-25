const express = require('express');
const helloRouter = require('./routes/hello');
const healthRouter = require('./routes/health');
const expensiveRouter = require('./routes/expensive');
const rateLimiter = require('./middleware/rateLimiter');

const app = express();

// Trust proxy header configuration
app.set('trust proxy', true);

// Body parser middleware
app.use(express.json());

// Apply rate limiter globally
app.use(rateLimiter);

// Routes
app.use('/', helloRouter);
app.use('/', healthRouter);
app.use('/', expensiveRouter);

module.exports = app;
