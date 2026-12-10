import fs from "fs";
import * as git from "isomorphic-git";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const get = require("simple-get");

const http = {
  request: async ({ url, method = "GET", headers = {}, body }) => {
    let payload;
    if (body) {
      const chunks = [];
      for await (const chunk of body) chunks.push(Buffer.from(chunk));
      payload = Buffer.concat(chunks);
    }
    return new Promise((resolve, reject) => {
      get({ url, method, headers, body: payload, timeout: 120000 }, (error, response) => {
        if (error) return reject(error);
        resolve({
          url: response.url || url,
          method,
          statusCode: response.statusCode,
          statusMessage: response.statusMessage,
          headers: response.headers,
          body: response,
        });
      });
    });
  },
};

try {
  await git.push({
    fs,
    http,
    dir: process.cwd(),
    remote: "origin",
    ref: "main",
    remoteRef: "main",
    force: true,
    onAuth: () => ({ headers: { Authorization: `Bearer ${process.env.SITES_PUSH_TOKEN}` } }),
  });
  console.log("PUSH_OK");
} catch (error) {
  console.error(error?.stack || error?.message || String(error));
  process.exitCode = 1;
}
