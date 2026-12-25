// Runs the real server on a spare port. Build it first.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";

const PORT = "18787";
const exe = "server/target/release/flickroom-server" + (process.platform === "win32" ? ".exe" : "");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let server;
const start = async () => {
  server = spawn(exe, { env: { ...process.env, PORT, HOST: "127.0.0.1" }, stdio: "ignore" });
  for (let i = 0; i < 50; i++) {
    if (await fetch(`http://127.0.0.1:${PORT}/`).then((r) => r.ok, () => false)) return;
    await wait(100);
  }
  throw Error("Server did not start");
};
// The port is only free again once the process is gone.
const stop = () => new Promise((r) => (server.once("exit", r), server.kill()));
before(start);
after(() => server.kill());

const reel = (code, url = `https://scontent.cdninstagram.com/${code}.mp4`) => ({ code, url, poster: "", user: "a", caption: "é".repeat(300) });
async function client(hello) {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
  const c = { ws, last: null, error: null, closed: false, sent: 0 };
  c.send = (m) => {
    if (m.t === "show" || m.t === "play") c.sent++;
    ws.send(JSON.stringify(m));
  };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === "state") c.last = m;
    if (m.t === "error") c.error = m.text;
    if (m.t === "pong") c.pong = m;
  };
  ws.onclose = () => (c.closed = true);
  await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)));
  c.send(hello);
  return c;
}
const until = async (check, what) => {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await wait(10);
  }
  assert.fail(what);
};
// Each client hears of a change at its own time. After this, c.last includes everything the server
// had handled before the call: a tap for an unknown Reel changes nothing, but it is acknowledged.
const settled = async (c) => {
  c.send({ t: "play", code: "NONE", on: true, ms: 0 });
  await until(() => c.last?.ack === c.sent, "settled");
};

test("shares swipes and pauses, and survives reconnects and a restart", async () => {
  const a = await client({ t: "create", id: "a" });
  await until(() => a.last, "created");
  const room = a.last.room;
  assert.match(room, /^[2-9A-HJ-NP-Z]{6}$/);
  a.send({ t: "show", reel: reel("FIRST"), ms: 0 });
  const b = await client({ t: "join", id: "b", room: room.toLowerCase(), make: false });
  await until(() => b.last?.reel?.code === "FIRST" && a.last.count === 2, "joined");
  b.send({ t: "show", reel: reel("SECOND"), ms: 0 });
  await until(() => a.last.reel?.code === "SECOND" && b.last.ack === 1, "swipe");
  b.send({ t: "play", code: "FIRST", on: false, ms: 5 });
  await until(() => b.last.ack === 2, "stale tap handled");
  assert.equal(b.last.playing, true);
  a.send({ t: "play", code: "SECOND", on: false, ms: 4321 });
  await until(() => !b.last.playing && b.last.ms === 4321, "pause");
  a.send({ t: "show", reel: reel("BAD", "https://example.com/x.mp4"), ms: 0 });
  await until(() => a.last.ack === 3, "bad link handled");
  await settled(b);
  assert.equal(b.last.reel.code, "SECOND");

  const again = await client({ t: "join", id: "b", room, make: true });
  await until(() => again.last, "rejoined");
  b.send({ t: "play", code: "SECOND", on: true, ms: 0 }); // The replaced connection has no say.
  await until(() => b.closed && again.last.reel.code === "SECOND", "takeover");
  await settled(again);
  assert.equal(again.last.count, 2);
  assert.equal(again.last.playing, false);
  again.ws.close();
  await until(() => a.last.count === 1, "leave");

  await stop();
  await until(() => a.closed, "server stop");
  await start();
  const typed = await client({ t: "join", id: "x", room, make: false });
  await until(() => typed.error, "unknown room");
  const back = await client({ t: "join", id: "a", room, make: true });
  await until(() => back.last?.room === room && back.last.reel === null, "room restored");
});

test("lists people and lets only the host scroll", async () => {
  const a = await client({ t: "create", id: "h1", name: "  Anna\u0007 " });
  await until(() => a.last, "created");
  const room = a.last.room;
  a.send({ t: "show", reel: reel("FIRST"), ms: 0 });
  const b = await client({ t: "join", id: "g1", room, make: false, name: "Ben" });
  await until(() => b.last?.count === 2 && b.last.reel, "joined");
  assert.deepEqual(b.last.people, [{ name: "Anna", host: true, you: false }, { name: "Ben", host: false, you: true }]);
  assert.ok(!JSON.stringify(b.last).includes("h1"), "device ids stay on the server");
  b.send({ t: "lock", on: true });
  b.send({ t: "name", name: "Benny" });
  await until(() => a.last.people[1]?.name === "Benny", "rename");
  assert.equal(a.last.lock, false, "guests cannot change the rule");
  a.send({ t: "lock", on: true });
  await until(() => b.last.lock, "locked");
  b.send({ t: "show", reel: reel("SECOND"), ms: 0 });
  await until(() => b.last.ack === 1, "guest swipe answered");
  await settled(a);
  assert.equal(a.last.reel.code, "FIRST");
  b.send({ t: "play", code: "FIRST", on: false, ms: 9 });
  await until(() => !a.last.playing, "guests may still pause");
  a.send({ t: "show", reel: reel("THIRD"), ms: 0 });
  await until(() => b.last.reel.code === "THIRD", "host swipe");
  a.ws.close();
  await until(() => b.last.host && b.last.count === 1, "guest steps in as host");
  b.send({ t: "show", reel: reel("FOURTH"), ms: 0 });
  await until(() => b.last.reel.code === "FOURTH", "stand-in host can scroll");
  const back = await client({ t: "join", id: "h1", room, make: true, name: "Anna" });
  await until(() => back.last?.host && !b.last.host, "creator is host again");
  await stop();
  await until(() => back.closed && b.closed, "server stop");
  await start();
  const b2 = await client({ t: "join", id: "g1", room, make: true, name: "Ben" });
  await until(() => b2.last?.host, "first one back");
  const a2 = await client({ t: "join", id: "h1", room, make: true, name: "Anna", owner: true, lock: true });
  await until(() => a2.last?.host && b2.last.lock && !b2.last.host, "creator restores the rule");
});

test("removes a room when the last person leaves", async () => {
  const a = await client({ t: "create", id: "e1", name: "Anna" });
  await until(() => a.last, "created");
  const room = a.last.room;
  const b = await client({ t: "join", id: "e2", room, make: false, name: "Ben" });
  await until(() => a.last.count === 2 && b.last, "joined");
  a.send({ t: "leave" });
  await until(() => a.closed && b.last.count === 1 && b.last.host, "others stay");
  b.send({ t: "leave" });
  await until(() => b.closed, "last one leaves");
  const late = await client({ t: "join", id: "e3", room, make: false, name: "Cem" });
  await until(() => late.error || late.last, "answer");
  assert.match(late.error ?? "joined", /no room/);
  // A lost connection keeps the room for a moment.
  const c = await client({ t: "create", id: "e4", name: "Dora" });
  await until(() => c.last, "created again");
  c.ws.close();
  await until(() => c.closed, "connection gone");
  const back = await client({ t: "join", id: "e5", room: c.last.room, make: false, name: "Emil" });
  await until(() => back.last, "room still there");
});

test("shows an invite page only for real codes", async () => {
  const page = await fetch(`http://127.0.0.1:${PORT}/j/fhb98s`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /FHB 98S/);
  assert.equal((await fetch(`http://127.0.0.1:${PORT}/j/%3Cscript%3E`)).status, 404);
});

test("refuses other websites and junk", async () => {
  const key = { connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", origin: "https://example.com" };
  const { request } = await import("node:http");
  const status = await new Promise((r) => request({ port: PORT, path: "/ws", headers: key }, (res) => (res.resume(), r(res.statusCode))).on("error", () => {}).end());
  assert.equal(status, 403);
  const c = await client({ t: "nonsense" });
  await until(() => c.closed, "junk closes");
});
