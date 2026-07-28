const fixedWindow = require('./fixedWindow');
const slidingWindow = require('./slidingWindow');
const luaSlidingWindow = require('./luaSlidingWindow');
const tokenBucket = require('./tokenBucket');

const registry = {
  fixed: fixedWindow,
  sliding: slidingWindow,
  luaSliding: luaSlidingWindow,
  tokenBucket: tokenBucket,
};

module.exports = registry;
