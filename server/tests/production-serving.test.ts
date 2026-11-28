import type { Server } from "node:http";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it } from "vitest";
import type { MultiplayerSocket } from "../../client/src/multiplayer-api.js";
import { createApplication } from "../src/app.js";

const servers: Server[] = [];
const temporaryDirectories: string[] = [];
const sockets: MultiplayerSocket[] = [];
const { io } = createRequire(new URL("../../client/package.json", import.meta.url))("socket.io-client") as {
  io: (origin: string, options: { transports: ["websocket"]; reconnection: false; timeout: number }) => MultiplayerSocket;
};

async function connectWebSocket(origin: string): Promise<MultiplayerSocket> {
  const socket = io(origin, { transports: ["websocket"], reconnection: false, timeout: 2000 });
  sockets.push(socket);
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("connect_error", reject);
  });
  return socket;
}

async function startProductionApp() {
  const directory = await mkdtemp(join(tmpdir(), "bela-client-build-"));
  temporaryDirectories.push(directory);
  await mkdir(join(directory, "assets"));
  await writeFile(join(directory, "index.html"), "<!doctype html><title>Bela test frontend</title>");
  await writeFile(join(directory, "assets", "app.js"), "window.belaReady = true;");
  const { httpServer } = createApplication({ production: true, clientDistPath: directory });
  servers.push(httpServer);
  await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
  const address = httpServer.address();
  if (!address || typeof address === "string") throw new Error("Test HTTP server failed to bind.");
  return `http://127.0.0.1:${address.port}`;
}

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.disconnect();
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  })));
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("production frontend serving", () => {
  it("serves built assets and the SPA entry point on direct navigation and refresh routes", async () => {
    const origin = await startProductionApp();
    const root = await fetch(`${origin}/`);
    const route = await fetch(`${origin}/private/room/ABC123`);
    const asset = await fetch(`${origin}/assets/app.js`);

    expect(root.status).toBe(200);
    expect(await root.text()).toContain("Bela test frontend");
    expect(route.status).toBe(200);
    expect(await route.text()).toContain("Bela test frontend");
    expect(await asset.text()).toContain("belaReady");
  });

  it("keeps development APIs unavailable and does not send API misses to the SPA", async () => {
    const origin = await startProductionApp();
    const devApi = await fetch(`${origin}/api/dev/match`);
    const missingApi = await fetch(`${origin}/api/not-real`);
    const health = await fetch(`${origin}/health`);

    expect(devApi.status).toBe(404);
    expect(missingApi.status).toBe(404);
    expect((await missingApi.json()).error).toBe("API endpoint not found.");
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: "ok" });
  });

  it("serves room WebSockets on the HTTP origin and rejects old session tokens on a fresh instance", async () => {
    const origin = await startProductionApp();
    expect((await fetch(origin)).status).toBe(200);
    const original = await connectWebSocket(origin);
    const created = await original.timeout(2000).emitWithAck("room:create");
    expect(created.ok).toBe(true);
    if (!created.ok) throw new Error(created.error.message);
    original.disconnect();

    const replacement = await connectWebSocket(await startProductionApp());
    const expired = await replacement.timeout(2000).emitWithAck("room:resume", {
      sessionToken: created.data.sessionToken,
    });
    expect(expired).toMatchObject({ ok: false, error: { code: "INVALID_SESSION" } });
    expect(await replacement.timeout(2000).emitWithAck("room:create")).toMatchObject({
      ok: true,
      data: { player: "player1" },
    });
  });
});
