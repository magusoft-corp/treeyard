import net from 'node:net';

const url = new URL(process.env.REDIS_URL ?? 'redis://127.0.0.1:6379');

export function redis(...args) {
  return new Promise((resolve, reject) => {
    const s = net.connect(Number(url.port || 6379), url.hostname);
    let buf = '';
    const done = (v) => {
      s.end();
      resolve(v);
    };
    s.on('data', (d) => {
      buf += d;
      const end = buf.indexOf('\r\n');
      if (end < 0) return;
      const type = buf[0];
      const head = buf.slice(1, end);
      if (type === '-') {
        s.end();
        return reject(new Error(head));
      }
      if (type === '$') {
        const n = Number(head);
        if (n === -1) return done(null);
        if (buf.length < end + 2 + n + 2) return;
        return done(buf.slice(end + 2, end + 2 + n));
      }
      done(type === ':' ? Number(head) : head);
    });
    s.on('error', reject);
    s.write(`*${args.length}\r\n${args.map((a) => `$${Buffer.byteLength(String(a))}\r\n${a}\r\n`).join('')}`);
  });
}
