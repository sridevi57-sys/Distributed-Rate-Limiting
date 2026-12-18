-- All decisions for a client execute atomically on the shared Redis primary.
local k, quota, restriction = KEYS[1], KEYS[2], KEYS[3]
local cfg = cjson.decode(ARGV[1])
local endpoint, algorithm, member = ARGV[2], ARGV[3], ARGV[4]
local base, window = tonumber(ARGV[5]), tonumber(ARGV[6])
local clock = redis.call('TIME')
local now = tonumber(clock[1])*1000 + math.floor(tonumber(clock[2])/1000)
local function counter(key, ttl)
  local n=redis.call('INCR',key)
  if n==1 then redis.call('EXPIRE',key,ttl) end
  return n
end
local c10=counter(k..':10',10)
local c60=counter(k..':60',60)
local cep=counter(k..':ep:'..endpoint,60)
local state=redis.call('HMGET',k,'score','baseline','samples','bucket','bucketCount','last','tainted','decayAt')
local old=tonumber(state[1]) or 0
local baseline=tonumber(state[2]) or 0
local samples=tonumber(state[3]) or 0
local bucket=math.floor(now/60000)
local previous=tonumber(state[4]) or bucket
local count=tonumber(state[5]) or 0
local tainted=tonumber(state[7]) or 0
local decayAt=tonumber(state[8]) or now
if previous~=bucket then
  if bucket-previous==1 and count>0 and tainted==0 then
    baseline=baseline==0 and count or baseline*0.8+count*0.2
    samples=samples+1
  end
  count=0; tainted=0
end
count=count+1
local signals={}; local reasons={}; local signal=0
local function add(reason,points)
  signal=signal+points
  table.insert(reasons,reason)
  table.insert(signals,{reason=reason,points=points})
end
-- Frequency and repetition alone are weak evidence when traffic fits its configured quota.
local expected10=base*10/window
local expected60=base*60/window
local excess=c10>math.max(cfg.frequency10s,expected10*1.5)
local sustained=c60>math.max(cfg.repeatedEndpoint60s,expected60*1.15)
if excess then add('High request frequency',35) end
if sustained and cep>=cfg.repeatedEndpoint60s and cep/c60>=0.8 then
  add('Repeated endpoint requests',30)
end
if samples>=3 and baseline>0 and c60>math.max(8,baseline*cfg.spikeMultiplier,expected60) then
  add('Traffic spike above client baseline',25)
end
if excess and sustained then add('Sustained excess traffic',15) end
local score=old
if signal>old then
  score=math.min(100,signal)
  decayAt=now
elseif signal<old then
  -- Decay in elapsed five-second steps, independent of request volume.
  local steps=math.floor((now-decayAt)/5000)
  score=math.max(signal,old-steps*cfg.recoveryPoints)
  decayAt=decayAt+steps*5000
else
  decayAt=now
end
if signal>0 or score>=cfg.mediumThreshold then tainted=1 end
redis.call('HSET',k,'score',score,'baseline',baseline,'samples',samples,'bucket',bucket,'bucketCount',count,'last',now,'tainted',tainted,'decayAt',decayAt)
redis.call('EXPIRE',k,86400)
local level='Low'; local multiplier=1
if score>=cfg.criticalThreshold then level='Critical'; multiplier=cfg.criticalMultiplier
elseif score>=cfg.highThreshold then level='High'; multiplier=cfg.highMultiplier
elseif score>=cfg.mediumThreshold then level='Medium'; multiplier=cfg.mediumMultiplier end
local limit=base
if cfg.adaptiveEnabled then limit=math.max(1,math.floor(base*multiplier)) end
local restricted=redis.call('TTL',restriction)
local allowed, remaining, retry, reason=false,0,0,'Quota exceeded'
if restricted>=0 then
  retry=math.max(1,restricted); reason='Administrative restriction'
elseif algorithm=='fixed' then
  local used=tonumber(redis.call('GET',quota)) or 0
  if used<limit then
    used=redis.call('INCR',quota)
    if used==1 then redis.call('EXPIRE',quota,window) end
    allowed=true; remaining=limit-used
  else retry=math.max(1,redis.call('TTL',quota)) end
elseif algorithm=='tokenBucket' then
  local data=redis.call('HMGET',quota,'tokens','lastRefill')
  local tokens=tonumber(data[1]) or limit
  local refill=limit/(window*1000)
  tokens=math.min(limit,tokens+math.max(0,now-(tonumber(data[2]) or now))*refill)
  if tokens>=1 then allowed=true; tokens=tokens-1; remaining=math.floor(tokens)
  else retry=math.max(1,math.ceil((1-tokens)/refill/1000)) end
  redis.call('HSET',quota,'tokens',tokens,'lastRefill',now)
  redis.call('EXPIRE',quota,window)
else
  redis.call('ZREMRANGEBYSCORE',quota,'-inf',now-window*1000)
  local used=redis.call('ZCARD',quota)
  if used<limit then
    redis.call('ZADD',quota,now,member)
    redis.call('EXPIRE',quota,window)
    allowed=true; remaining=limit-used-1
  else
    local oldest=redis.call('ZRANGE',quota,used-limit,used-limit,'WITHSCORES')
    retry=math.max(1,math.ceil((tonumber(oldest[2])+window*1000-now)/1000))
  end
end
if allowed then reason='Within effective quota' end
local recovery=score<old and 'Recovering' or (score>0 and signal<score and 'Cooldown' or 'Stable')
return cjson.encode({allowed=allowed,remaining=remaining,retryAfter=retry,limit=limit,baseLimit=base,window=window,reason=reason,
behavior={score=score,previousScore=old,level=level,requests10s=c10,requests60s=c60,endpoint60s=cep,baselineRate=baseline,
reasons=#reasons==0 and cjson.decode('[]') or reasons,signals=#signals==0 and cjson.decode('[]') or signals,
restrictionSeconds=math.max(0,restricted),recovery=recovery},observedAt=now})
