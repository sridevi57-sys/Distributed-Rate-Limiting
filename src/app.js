const express = require('express');
const helloRouter = require('./routes/hello');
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

module.exports = app;
