-- Server time makes scoring independent of application host clock skew.
local clock=redis.call('TIME')
local now=tonumber(clock[1])*1000+math.floor(tonumber(clock[2])/1000)
local k=KEYS[1]
local cfg=cjson.decode(ARGV[1])
local endpoint=ARGV[2]
local short=k..':10'; local minute=k..':60'; local ep=k..':ep:'..endpoint
local c10=redis.call('INCR',short); if c10==1 then redis.call('PEXPIRE',short,10000) end
local c60=redis.call('INCR',minute); if c60==1 then redis.call('PEXPIRE',minute,60000) end
local cep=redis.call('INCR',ep); if cep==1 then redis.call('PEXPIRE',ep,60000) end
local old=tonumber(redis.call('HGET',k,'score') or '0')
local baseline=tonumber(redis.call('HGET',k,'baseline') or '0')
local samples=tonumber(redis.call('HGET',k,'samples') or '0')
local bucket=math.floor(now/60000)
local previousBucket=tonumber(redis.call('HGET',k,'bucket') or bucket)
local bucketCount=tonumber(redis.call('HGET',k,'bucketCount') or '0')
local peak=tonumber(redis.call('HGET',k,'peak') or '0')
-- Only completed, adjacent, low-risk minutes train the baseline.
if bucket~=previousBucket then
  if bucket-previousBucket==1 and peak<cfg.mediumThreshold and bucketCount>0 then
    if samples==0 then baseline=bucketCount else baseline=baseline*0.8+bucketCount*0.2 end
    samples=samples+1
  end
  bucketCount=0; peak=0
end
bucketCount=bucketCount+1
local contributions={}; local signal=0
local learned=samples>=3 and baseline>0
local burstThreshold=math.max(cfg.frequency10s,learned and baseline/6*cfg.spikeMultiplier or 0)
local burst=c10>burstThreshold
local repetition=cep>=cfg.repeatedEndpoint60s and cep/math.max(c60,1)>=0.9
local spike=learned and c60>baseline*cfg.spikeMultiplier
local sustained=c10>burstThreshold*3
local function add(name,points)
  table.insert(contributions,{indicator=name,points=points}); signal=signal+points
end
-- Volume alone and endpoint concentration alone do not establish abuse.
if burst then add('Frequency above burst threshold',15) end
if repetition and burst then add('Concentrated endpoint burst',25) end
if spike then add('Deviation from learned minute baseline',30) end
if sustained then add('Extreme short-window pressure',35) end
local last=tonumber(redis.call('HGET',k,'decayedAt') or now)
local elapsed=math.max(0,now-last)
local recovered=math.max(0,old-elapsed/1000*cfg.recoveryPoints)
local score=math.min(100,math.max(recovered,signal))
peak=math.max(peak,score)
redis.call('HSET',k,'score',score,'baseline',baseline,'samples',samples,'bucket',bucket,'bucketCount',bucketCount,'peak',peak,'decayedAt',now)
redis.call('EXPIRE',k,86400)
local reasons={}; for _,v in ipairs(contributions) do table.insert(reasons,v.indicator) end
return cjson.encode({score=math.floor(score+0.5),previousScore=math.floor(old+0.5),requests10s=c10,requests60s=c60,endpoint60s=cep,baselineRate=baseline,baselineSamples=samples,recoveryStatus=score<old and 'recovering' or (score==0 and 'normal' or 'observing'),contributions=#contributions==0 and cjson.decode('[]') or contributions,reasons=#reasons==0 and cjson.decode('[]') or reasons,observedAt=now})
