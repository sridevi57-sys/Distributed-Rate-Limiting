const fs=require('fs');
const path=require('path');
const redis=require('../config/redis');
const scripts={
 fixed: `local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],ARGV[4]) end; local ttl=redis.call('TTL',KEYS[1]); if n>tonumber(ARGV[3]) then return {0,0,math.max(1,ttl)} end; return {1,tonumber(ARGV[3])-n,0}`,
 sliding: fs.readFileSync(path.join(__dirname,'../lua/slidingWindow.lua'),'utf8'),
 luaSliding: fs.readFileSync(path.join(__dirname,'../lua/slidingWindow.lua'),'utf8'),
 tokenBucket: fs.readFileSync(path.join(__dirname,'../lua/tokenBucket.lua'),'utf8'),
};
// Re-read shared risk at the atomic quota decision, so concurrent evaluations
// cannot enforce a stale, more permissive quota after the risk has increased.
const prefix=`local limit=tonumber(ARGV[3]);
if KEYS[2]~='' and ARGV[6]~='' then
 local p=cjson.decode(ARGV[6]); local score=tonumber(redis.call('HGET',KEYS[2],'score') or '0'); local m=1;
 if score>=p.criticalThreshold then m=p.criticalMultiplier elseif score>=p.highThreshold then m=p.highMultiplier elseif score>=p.mediumThreshold then m=p.mediumMultiplier end;
 limit=math.max(1,math.floor(tonumber(ARGV[7])*m)); ARGV[3]=tostring(limit);
end
local clock=redis.call('TIME');local now=tonumber(clock[1])*1000+math.floor(tonumber(clock[2])/1000);ARGV[1]=tostring(now);ARGV[2]=tostring(now-tonumber(ARGV[4])*1000);
local function enforce()
`;
for(const [name,body] of Object.entries(scripts)) {
 const adapt=name==='tokenBucket'?`local cap=ARGV[3];local win=ARGV[4];local time=ARGV[1];ARGV[1]=cap;ARGV[2]=tostring(tonumber(cap)/(tonumber(win)*1000));ARGV[3]=time;\n`:'';
 redis.defineCommand(`atomic_${name}`,{numberOfKeys:2,lua:prefix+adapt+body+'\nend\nlocal r=enforce();table.insert(r,limit);return r'});
}
async function check(algorithm,key,limit,window,clientId,policy,baseLimit) {
 const r=await redis[`atomic_${algorithm}`](key,`bg:client:${clientId}`,0,0,limit,window,require('crypto').randomUUID(),policy?JSON.stringify(policy):'',baseLimit);
 return {allowed:r[0]===1,remaining:r[1],retryAfter:r[2],limit:r[3]};
}
module.exports={check};
