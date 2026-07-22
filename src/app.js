const express = require('express');
const helloRouter = require('./routes/hello');

const app = express();

// Trust proxy header configuration
app.set('trust proxy', true);

// Body parser middleware
app.use(express.json());

// Routes
app.use('/', helloRouter);

module.exports = app;
