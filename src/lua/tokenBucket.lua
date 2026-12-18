local key = KEYS[1]
local capacity = tonumber(ARGV[1])
local refillRate = tonumber(ARGV[2]) -- tokens per millisecond
local now = tonumber(ARGV[3])
local window = tonumber(ARGV[4])

-- Get current bucket state
local data = redis.call('HMGET', key, 'tokens', 'lastRefill')
local tokens = tonumber(data[1])
local lastRefill = tonumber(data[2])

if not tokens then
    -- Initialize new bucket at full capacity
    tokens = capacity
    lastRefill = now
else
    tokens = math.min(capacity, tokens)
    -- Calculate refilled tokens since last refill check
    local elapsed = now - lastRefill
    if elapsed > 0 then
        local refill = elapsed * refillRate
        tokens = math.min(capacity, tokens + refill)
        lastRefill = now
    end
end

if tokens >= 1 then
    tokens = tokens - 1
    redis.call('HMSET', key, 'tokens', tokens, 'lastRefill', lastRefill)
    redis.call('EXPIRE', key, window)
    return {1, math.floor(tokens), 0} -- allowed = 1 (true), remaining, retryAfter = 0
else
    -- Calculate wait time until at least 1 token is refilled
    local needed = 1 - tokens
    local waitMs = needed / refillRate
    local retryAfter = math.ceil(waitMs / 1000)
    if retryAfter < 1 then
        retryAfter = 1
    end
    
    redis.call('HMSET', key, 'tokens', tokens, 'lastRefill', lastRefill)
    redis.call('EXPIRE', key, window)
    return {0, 0, retryAfter} -- allowed = 0 (false), remaining = 0, retryAfter
end
