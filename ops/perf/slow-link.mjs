// A phone's link for a real browser on the real network: an HTTP CONNECT proxy on 127.0.0.1 that
// holds every byte back by half the round trip each way and lets them through at one shared rate
// per direction, as a mobile link does (t29883).
//
// Chromium's own throttling (CDP Network.emulateNetworkConditions, used by cold-visit.mjs) shapes
// only the requests a page makes. Requests the browser makes for itself, such as Speculation Rules
// prefetches, pass at full speed, so a probe throttled that way never sees them compete with the
// page's fonts. Through this proxy every request shares one link, and the server's own priorities
// still apply. Point Playwright at it with `proxy: { server: 'http://127.0.0.1:<port>' }`; it
// tunnels HTTPS only (CONNECT), so use it against production or the preview target.
//
// usage: node ops/perf/slow-link.mjs [port=0] [rttMs=150] [downKbps=1600] [upKbps=750]
// Prints the port it listens on. Defaults are Lighthouse's "Slow 4G".
import net from 'node:net';

const [portArg = '0', rttArg = '150', downArg = '1600', upArg = '750'] = process.argv.slice(2);
const oneWay = Number(rttArg) / 2;
const SEGMENT = 1460;

/**
 * One direction of the link: when a segment queued now leaves the far end, in ms from now.
 * @param {number} kbps
 */
function link(kbps) {
  const bytesPerMs = (kbps * 1024) / 8 / 1000;
  let free = Date.now();
  /** @param {number} bytes */
  return (bytes) => {
    const start = Math.max(Date.now(), free);
    free = start + bytes / bytesPerMs;
    return free - Date.now() + oneWay;
  };
}
const down = link(Number(downArg));
const up = link(Number(upArg));

/**
 * Copy `from` to `to` through `wait`, pausing `from` while a bandwidth-delay product is queued.
 * @param {net.Socket} from
 * @param {net.Socket} to
 * @param {(bytes: number) => number} wait
 */
function shape(from, to, wait) {
  let queued = 0;
  from.on('data', (chunk) => {
    const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    for (let i = 0; i < bytes.length; i += SEGMENT) {
      const segment = bytes.subarray(i, i + SEGMENT);
      queued++;
      if (queued > 20) from.pause();
      setTimeout(() => {
        if (!to.destroyed) to.write(segment);
        queued--;
        if (queued <= 8) from.resume();
      }, wait(segment.length));
    }
  });
  from.on('end', () => setTimeout(() => to.end(), oneWay + 50));
  from.on('error', () => to.destroy());
}

const server = net.createServer((client) => {
  client.once('data', (head) => {
    const target = /^CONNECT ([^:\s]+):(\d+) /.exec(head.toString());
    if (!target) return client.destroy();
    const upstream = net.connect(Number(target[2]), target[1], () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      shape(upstream, client, down);
      shape(client, upstream, up);
    });
    upstream.on('error', () => client.destroy());
  });
  client.on('error', () => {});
});
server.listen(Number(portArg), '127.0.0.1', () => {
  const address = server.address();
  console.log(typeof address === 'object' && address ? address.port : address);
});
