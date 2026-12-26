#!/usr/local/bin/node
import { lstatSync, realpathSync, unlinkSync } from "node:fs";
import { createConnection } from "node:net";
import { resolve, sep } from "node:path";
import Fastify from "fastify";
import serveStatic from "@fastify/static";

const socket = process.env.HARNESS_PREVIEW_SOCKET;
const [directory, ...extra] = process.argv.slice(2);
if (directory === "--help") {
  console.log(
    "web-preview DIST — serve a built site on this workspace's preview socket",
  );
  process.exit(0);
}
if (!socket || extra.length)
  throw Error(
    "Run in a Node worker connected to Chromium. Usage: web-preview DIST",
  );
const base = realpathSync(process.env.HARNESS_WORK_DIR);
const root = realpathSync(resolve(directory || "dist"));
if (
  !root.startsWith(base + sep) ||
  !lstatSync(resolve(root, "index.html")).isFile()
) {
  throw Error("Build a site in a subdirectory of this workspace first");
}

// A cancelled background job may leave a stale socket. Never replace a live server.
const previous = lstatSync(socket, { throwIfNoEntry: false });
if (previous) {
  if (!previous.isSocket()) throw Error("Invalid preview socket");
  await new Promise((ok, fail) => {
    const probe = createConnection(socket);
    probe.once("connect", () => {
      probe.destroy();
      fail(Error("Stop the previous preview job in this workspace first"));
    });
    probe.once("error", (e) => {
      if (e.code === "ENOENT") return ok();
      if (e.code !== "ECONNREFUSED") return fail(e);
      try {
        const stale = lstatSync(socket);
        if (!stale.isSocket() || previous.ino !== stale.ino)
          throw Error("Preview changed. Retry.");
        unlinkSync(socket);
        ok();
      } catch (error) {
        fail(error);
      }
    });
  });
}

const app = Fastify();
if (!directory) {
  // Replace this example route with your API. It runs alongside the built site.
  app.post("/api/orders", async (request, reply) => {
    if (request.body?.period === "week")
      return { values: [38, 42, 34, 57, 48, 71, 62] };
    if (request.body?.period === "previous")
      return { values: [26, 34, 29, 43, 41, 52, 48] };
    return reply.code(400).send({ error: "Unknown period" });
  });
}
await app.register(serveStatic, { root });
await app.listen({ path: socket });
console.log("Preview ready on the workspace socket");
