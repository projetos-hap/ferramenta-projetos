// Local-only proxy: forwards to the vinext dev server, adding the identity
// headers the hosting platform normally injects. Nothing in the app changes.
import http from "node:http";
import net from "node:net";

const TARGET = { host: "localhost", port: 3000 };
const PORT = 3100;
const EMAIL = process.env.PORTAL_DEV_EMAIL ?? "sheila.diogenes@hapvida.com.br";
const NAME = process.env.PORTAL_DEV_NAME ?? "Sheila Dárcia Diógenes de Freitas";

const identity = {
  "oai-authenticated-user-id": `dev-${EMAIL}`,
  "oai-authenticated-user-email": EMAIL,
  "oai-authenticated-user-full-name": encodeURIComponent(NAME),
  "oai-authenticated-user-full-name-encoding": "percent-encoded-utf-8",
};

const targetOrigin = `http://${TARGET.host}:${TARGET.port}`;

const server = http.createServer((req, res) => {
  if (req.url?.startsWith("/signin-with-chatgpt")) {
    const returnTo = new URL(req.url, "http://localhost").searchParams.get("return_to") || "/";
    res.writeHead(302, { location: returnTo });
    res.end();
    return;
  }
  const headers = { ...req.headers, ...identity, host: `${TARGET.host}:${TARGET.port}` };
  // The worker compares Origin against its own URL, and we just rewrote Host,
  // so the browser's Origin has to be restated in the target's terms.
  if (headers.origin) headers.origin = targetOrigin;
  const upstream = http.request({ ...TARGET, path: req.url, method: req.method, headers }, response => {
    res.writeHead(response.statusCode ?? 502, response.headers);
    response.pipe(res);
  });
  upstream.on("error", error => {
    res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
    res.end(`Dev server indisponivel na porta ${TARGET.port}: ${error.message}`);
  });
  req.pipe(upstream);
});

// Vite's HMR runs over websockets, so the upgrade handshake has to pass through.
server.on("upgrade", (req, socket, head) => {
  const upstream = net.connect(TARGET.port, TARGET.host, () => {
    const lines = Object.entries({ ...req.headers, ...identity })
      .map(([key, value]) => `${key}: ${value}`)
      .join("\r\n");
    upstream.write(`${req.method} ${req.url} HTTP/1.1\r\n${lines}\r\n\r\n`);
    if (head?.length) upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
  upstream.on("error", () => socket.destroy());
  socket.on("error", () => upstream.destroy());
});

server.listen(PORT, () => {
  console.log(`proxy pronto: http://localhost:${PORT}  ->  http://localhost:${TARGET.port}`);
  console.log(`identidade: ${NAME} <${EMAIL}>`);
});
