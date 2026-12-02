import http from 'node:http';
import { readFile } from 'node:fs/promises';

const api = process.env.API_URL ?? 'http://api:3000';

http
  .createServer(async (req, res) => {
    if (req.url.startsWith('/api/')) {
      try {
        const r = await fetch(api + req.url);
        res.statusCode = r.status;
        return res.end(await r.text());
      } catch {
        res.statusCode = 502;
        return res.end('This workspace has no API; add the api repo to it');
      }
    }
    res.setHeader('content-type', 'text/html');
    res.end(await readFile(new URL('./index.html', import.meta.url)));
  })
  .listen(8080, () => console.log('web listening on 8080'));
