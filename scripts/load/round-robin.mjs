// A minimal TCP round-robin balancer for LOCAL scale-out measurements (not for production use; no health checks, no TLS).
//   node scripts/load/round-robin.mjs 3100 3101,3102,3103,3104
// It lets scripts/load/http-load.mjs drive several identical `next start` instances as one site, so the throughput of 1 instance can be compared
// with N instances on the same machine. It forwards bytes untouched, so keep-alive connections stay pinned to one instance (as a CDN or load balancer's connection pool would).
import net from "node:net";
const [listen, targets] = process.argv.slice(2);
const ports = targets.split(",").map(Number);
let i = 0;
net.createServer((client) => {
  const upstream = net.connect(ports[i++ % ports.length], "127.0.0.1");
  client.pipe(upstream).pipe(client);
  const end = () => { client.destroy(); upstream.destroy(); };
  client.on("error", end); upstream.on("error", end);
}).listen(Number(listen), () => console.log(`balancing :${listen} -> ${ports.join(", ")}`));
