const fixedWindow = require('./fixedWindow');
const slidingWindow = require('./slidingWindow');

const registry = {
  fixed: fixedWindow,
  sliding: slidingWindow,
};

module.exports = registry;
