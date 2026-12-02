import { redis } from './redis.js';

await redis('SET', 'greeting', 'hello from the seeded test data');
await redis('SET', 'visits', '0');
console.log('seeded');
