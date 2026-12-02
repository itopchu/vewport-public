/**
 * E2E loopback shim.
 *
 * The Playwright suite (and the app bundles it drives) address the stack at
 * `localhost:4400` / `localhost:4402` — the HOST port mappings. Run from inside
 * the web container those names resolve to the container's own loopback, where
 * nothing listens, so every dashboard/player XHR fails and the suite dies at
 * the first mutation.
 *
 * This forwards the container's loopback to the compose service addresses so
 * `localhost:<host-port>` means the same thing inside the container as it does
 * on the host. No app config, env, or test URL is changed.
 */
const net = require('net');

const ROUTES = [
  { listen: 4400, host: 'api', port: 4000 },
  { listen: 4402, host: 'player', port: 4402 },
];

for (const route of ROUTES) {
  net
    .createServer((client) => {
      const upstream = net.connect(route.port, route.host);
      client.on('error', () => upstream.destroy());
      upstream.on('error', () => client.destroy());
      client.pipe(upstream);
      upstream.pipe(client);
    })
    .listen(route.listen, '127.0.0.1', () => {
      console.log(`loopback ${route.listen} -> ${route.host}:${route.port}`);
    });
}
