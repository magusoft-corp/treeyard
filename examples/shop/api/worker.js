import { redis } from './redis.js';

setInterval(async () => {
  const n = await redis('INCR', 'worker:ticks');
  if (n % 10 === 0) console.log(`worker tick ${n}`);
}, 1000);
console.log('worker started');
