import { connect, createServer, type Server, type Socket } from 'node:net';
import { hostname, networkInterfaces } from 'node:os';
import { randomBytes } from 'node:crypto';
import { paths } from './paths.js';
import { readJson, writeJsonAtomic } from './fsutil.js';

/** IPv4 addresses other machines can reach this one at. */
export function lanAddresses(): string[] {
  const out: string[] = [];
  // Docker's and other container bridges have addresses too, but no other machine reaches this one through them.
  const virtual = /^(docker|br-|veth|virbr|cni|podman|lxc|vmnet|utun|bridge)/;
  for (const [name, list] of Object.entries(networkInterfaces())) for (const i of list ?? []) if (i.family === 'IPv4' && !i.internal && !virtual.test(name)) out.push(i.address);
  return [...new Set(out)];
}

/** Whether a connection comes from this machine itself; everything else is a network session. */
export function isLoopback(address: string | undefined): boolean {
  if (!address) return false;
  const a = address.startsWith('::ffff:') ? address.slice(7) : address;
  return a === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(a);
}

/** Names a browser on another machine may use for this one. */
export function networkHosts(extra: string[] = []): string[] {
  const h = hostname().toLowerCase();
  const names = [...lanAddresses(), h, h.includes('.') ? '' : `${h}.local`, ...extra.map((x) => String(x).trim().toLowerCase())];
  return [...new Set(names.filter(Boolean))];
}

const newToken = () => randomBytes(24).toString('hex');

async function saveToken(token: string): Promise<string> {
  await writeJsonAtomic(paths.network(), { token }, { mode: 0o600 });
  return token;
}

/** The token of the network link; it outlives restarts so a bookmarked link keeps working. */
export async function networkToken(): Promise<string> {
  const cur = (await readJson<{ token?: string }>(paths.network(), {})).token;
  return typeof cur === 'string' && cur.length >= 32 ? cur : saveToken(newToken());
}

export function rotateNetworkToken(): Promise<string> {
  return saveToken(newToken());
}

/** Makes ports that listen on 127.0.0.1 reachable at the machine's network addresses, at the same port numbers. */
export class PortForwarder {
  private listeners = new Map<string, { server: Server; sockets: Set<Socket> }>();

  reconcile(ports: number[], addresses: string[] = lanAddresses()): Promise<void> {
    const want = new Map<string, { address: string; port: number }>();
    for (const address of addresses) for (const port of ports) want.set(`${address}:${port}`, { address, port });
    for (const k of [...this.listeners.keys()]) if (!want.has(k)) this.drop(k);
    return Promise.all([...want].filter(([k]) => !this.listeners.has(k)).map(([k, w]) => this.open(k, w.address, w.port))).then(() => {});
  }

  list(): string[] {
    return [...this.listeners.keys()];
  }

  close(): void {
    for (const k of [...this.listeners.keys()]) this.drop(k);
  }

  private open(key: string, address: string, port: number): Promise<void> {
    const sockets = new Set<Socket>();
    const server = createServer((from) => {
      const to = connect(port, '127.0.0.1');
      for (const s of [from, to]) {
        sockets.add(s);
        s.on('error', () => {});
        s.on('close', () => sockets.delete(s));
      }
      from.on('close', () => to.destroy());
      to.on('close', () => from.destroy());
      from.pipe(to).pipe(from);
    });
    this.listeners.set(key, { server, sockets });
    return new Promise((resolve) => {
      // A port something else already serves on this address (a host service bound to every interface) needs no forward.
      server.once('error', () => {
        if (this.listeners.get(key)?.server === server) this.listeners.delete(key);
        resolve();
      });
      server.listen(port, address, () => resolve());
    });
  }

  private drop(key: string): void {
    const l = this.listeners.get(key);
    if (!l) return;
    this.listeners.delete(key);
    l.server.close(() => {});
    for (const s of l.sockets) s.destroy();
  }
}
