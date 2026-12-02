import http from 'node:http';
import { redis } from './redis.js';

const port = Number(process.env.PORT ?? 3000);

http
  .createServer(async (req, res) => {
    try {
      if (req.url === '/health') return res.end('ok');
      if (req.url === '/api/visits') {
        const visits = await redis('INCR', 'visits');
        const greeting = (await redis('GET', 'greeting')) ?? 'not seeded';
        res.setHeader('content-type', 'application/json');
        return res.end(JSON.stringify({ visits, greeting }));
      }
      res.statusCode = 404;
      res.end('not found');
    } catch (e) {
      res.statusCode = 500;
      res.end(String(e.message));
    }
  })
  .listen(port, process.env.HOST ?? '0.0.0.0', () => console.log(`api listening on ${port}`));
