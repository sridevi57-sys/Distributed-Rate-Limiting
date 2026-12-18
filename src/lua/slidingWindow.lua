local key = KEYS[1]
local now = tonumber(ARGV[1])
local cutoff = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local window = tonumber(ARGV[4])
local member = ARGV[5]

-- Add current request timestamp to the sorted set
redis.call('ZADD', key, now, member)

-- Remove expired timestamps older than current window
redis.call('ZREMRANGEBYSCORE', key, '-inf', cutoff)

-- Get the count of remaining requests in the sliding window
local count = redis.call('ZCARD', key)

-- Update TTL to clean up idle sorted sets
redis.call('EXPIRE', key, window)

if count > limit then
    -- Remove the member we just added so this blocked request doesn't consume quota
    redis.call('ZREM', key, member)

    -- Get the oldest request in the set to determine when the window slides next
    -- With a reduced quota, enough entries must expire to fall below the NEW limit.
    local position = math.max(0, count - 1 - limit)
    local oldest = redis.call('ZRANGE', key, position, position, 'WITHSCORES')
    local retryAfter = window

    if oldest and #oldest >= 2 then
        local oldestTimestamp = tonumber(oldest[2])
        local waitMs = (oldestTimestamp + (window * 1000)) - now
        retryAfter = math.ceil(waitMs / 1000)
    end

    if retryAfter < 1 then
        retryAfter = 1
    end

    return {0, 0, retryAfter} -- allowed = 0 (false), remaining = 0, retryAfter
else
    local remaining = limit - count
    if remaining < 0 then
        remaining = 0
    end
    return {1, remaining, 0} -- allowed = 1 (true), remaining, retryAfter = 0
end
