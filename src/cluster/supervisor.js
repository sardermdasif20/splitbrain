// Runs a real cluster: five OS processes talking TCP, a chaos layer, the
// clients, the auditor, and the web server for the control room.
import { fork } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Arena } from '../core/arena.js';
import { makeRng } from '../core/rng.js';
import { frame, onFrames } from './frames.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

export class Cluster extends Arena {
  constructor({ basePort = 7101, dir = path.join(ROOT, 'data'), ...rest } = {}) {
    super({ rng: makeRng(Date.now()), ...rest });
    this.dir = dir;
    this.ports = Object.fromEntries(this.ids.map((id, i) => [id, basePort + i]));
    this.procs = {};
    this.up = {}; // which nodes are supposed to be running
    this.dying = {}; // killed, but the OS has not reported the exit yet
    this.lastStatus = {};
    this.sockets = {};
    this.packets = [];
    this.origin = Date.now();
    this.epoch = 0;
    this.reset();
    this.timer = setInterval(() => this.tickClients(this.now), 10);
  }

  get now() {
    return performance.timeOrigin + performance.now() - (this.origin ?? Date.now());
  }

  // The old process must be gone before a new one takes over its port and file.
  spawn(id) {
    this.up[id] = true;
    if (!this.dying[id]) this.launch(id);
  }

  launch(id) {
    const epoch = this.epoch;
    const config = {
      id, ports: this.ports, sabotage: this.sabotage, file: path.join(this.dir, `${epoch}`, `${id}.wal`),
    };
    const child = fork(path.join(ROOT, 'src/cluster/node.js'), [JSON.stringify(config)]);
    this.procs[id] = child;
    child.on('message', (m) => {
      if (epoch !== this.epoch) return;
      this.lastStatus[id] = m.status;
      for (const e of m.events) this.auditor.nodeEvent(id, e, this.now);
      for (const p of m.sent) this.packets.push({ from: id, ...p, at: p.at - this.origin });
      if (this.packets.length > 400) this.packets.splice(0, this.packets.length - 400);
    });
    child.on('error', () => {});
    child.on('exit', () => {
      if (this.dying[id] === child) {
        delete this.dying[id];
        if (this.up[id]) this.launch(id);
        return;
      }
      delete this.procs[id];
      this.up[id] = false;
      this.log('kill', `${id} exited on its own`);
    });
    this.tell(id);
  }

  tell(id) {
    const cut = this.ids.filter((x) => x !== id && this.isCut(id, x));
    const child = this.procs[id];
    if (child?.connected) child.send({ cut, delay: this.net.delay, loss: this.net.loss }, () => {});
  }

  changed() {
    this.ids.forEach((id) => this.tell(id));
  }

  // SIGKILL: no warning, no cleanup, no chance to flush anything.
  kill(id) {
    this.up[id] = false;
    const child = this.procs[id];
    if (!child) return;
    delete this.procs[id];
    this.dying[id] = child;
    child.kill('SIGKILL');
  }

  revive(id) {
    this.spawn(id);
  }

  reset() {
    this.epoch = Date.now();
    this.ids.forEach((id) => this.kill(id));
    try {
      fs.rmSync(this.dir, { recursive: true, force: true });
    } catch {
      // A dying process still holds its file. Each run has its own folder, so
      // the leftovers are harmless and the next reset removes them.
    }
    fs.mkdirSync(path.join(this.dir, `${this.epoch}`), { recursive: true });
    this.lastStatus = {};
    this.packets = [];
    this.ids.forEach((id) => this.spawn(id));
  }

  nodeStatus(id) {
    const s = this.lastStatus[id];
    if (this.up[id]) return { role: 'follower', term: 0, commit: 0, last: 0, snapIndex: 0, tail: [], ...s, id, alive: true, pid: this.procs[id]?.pid };
    return { ...s, id, alive: false, role: 'dead' };
  }

  clientSend(to, req) {
    let s = this.sockets[to];
    if (!s) {
      s = this.sockets[to] = net.connect(this.ports[to], '127.0.0.1');
      onFrames(s, (r) => this.clientReply(r, this.now));
      s.on('close', () => this.sockets[to] === s && delete this.sockets[to]);
    }
    s.write(frame(req));
  }

  ask(op) {
    return new Promise((resolve) => this.you.queue.push({ op, done: resolve }));
  }

  close() {
    clearInterval(this.timer);
    this.ids.forEach((id) => this.kill(id));
    Object.values(this.sockets).forEach((s) => s.destroy());
  }
}

export function serve(cluster, port) {
  const allowed = new Set([`localhost:${port}`, `127.0.0.1:${port}`]);
  const json = (res, code, body) => {
    res.writeHead(code, { 'content-type': 'application/json' });
    res.end(`${JSON.stringify(body)}\n`);
  };
  const readBody = async (req) => {
    let body = '';
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 65536) throw new Error('body too large');
    }
    return body;
  };

  return http.createServer(async (req, res) => {
    try {
      // This server can kill processes. Refuse other sites (DNS rebinding, CSRF).
      const origin = req.headers.origin;
      if (!allowed.has(req.headers.host) || (origin && !allowed.has(origin.replace('http://', '')))) {
        return json(res, 403, { error: 'local requests only' });
      }
      const { pathname } = new URL(req.url, 'http://localhost');

      if (pathname === '/live') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
        let mark = cluster.now;
        const push = () => {
          const packets = cluster.packets.filter((p) => p.at > mark);
          if (packets.length) mark = packets.reduce((m, p) => Math.max(m, p.at), mark);
          res.write(`data: ${JSON.stringify({ ...cluster.view(), packets })}\n\n`);
        };
        push();
        const timer = setInterval(push, 80);
        req.on('close', () => clearInterval(timer));
        return;
      }
      if (pathname === '/act' && req.method === 'POST') {
        const { name, arg = null } = JSON.parse(await readBody(req));
        cluster.act(name, arg);
        return json(res, 200, { ok: true });
      }
      if (pathname.startsWith('/kv/')) {
        const key = decodeURIComponent(pathname.slice(4));
        let op;
        if (req.method === 'GET') op = { op: 'get', key };
        else if (req.method === 'DELETE') op = { op: 'del', key };
        else if (req.method === 'PUT') op = { op: 'put', key, value: await readBody(req) };
        else if (req.method === 'POST') op = { op: 'incr', key };
        else return json(res, 405, { error: 'use GET, PUT, POST or DELETE' });
        const answer = await cluster.ask(op);
        return answer.error
          ? json(res, 503, { error: 'No majority answered in time. The write may or may not have happened.' })
          : json(res, 200, answer.result);
      }

      const file = pathname === '/' ? 'index.html' : pathname.slice(1);
      const base = file.startsWith('core/') ? path.join(ROOT, 'src') : path.join(ROOT, 'web');
      const full = path.resolve(base, file);
      if (!full.startsWith(base + path.sep) || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
        return json(res, 404, { error: 'not found' });
      }
      res.writeHead(200, {
        'content-type': MIME[path.extname(full)] ?? 'application/octet-stream', 'cache-control': 'no-store',
      });
      res.end(fs.readFileSync(full));
    } catch (e) {
      if (!res.headersSent) json(res, 400, { error: e.message });
    }
  }).listen(port, '127.0.0.1');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const port = Number(process.env.PORT ?? 7100);
  const cluster = new Cluster({ basePort: port + 1 });
  serve(cluster, port).on('listening', () => {
    console.log(`SplitBrain is running: http://localhost:${port}`);
    cluster.ids.forEach((id) => console.log(`  ${id}  pid ${cluster.procs[id]?.pid}  port ${cluster.ports[id]}`));
  }).on('error', (e) => {
    console.error(e.code === 'EADDRINUSE' ? `Port ${port} is taken. Try PORT=7200 npm start` : e.message);
    cluster.close();
    process.exit(1);
  });
  const stop = () => {
    cluster.close();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
