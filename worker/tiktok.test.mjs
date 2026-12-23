// node tiktok.test.mjs : a pretend TikTok, never the real one. `node tiktok.test.mjs serve` opens the page against it on :8799.
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { handle, tick, checkPost, captionFor } from "./tiktok.js";
const page = readFileSync(new URL("./tiktok.html", import.meta.url), "utf8"), serve = process.argv[2] === "serve", real = globalThis.fetch;
const kv = new Map(), KV = { get: async (k) => kv.get(k) ?? null, put: async (k, v) => void kv.set(k, v), delete: async (k) => void kv.delete(k) };
const SIZE = 40 * 1024 * 1024 + 7, file = process.env.VIDEO || "https://pub-64ebd68602a3406a8179a2353462c4fb.r2.dev/five-stones.mp4";
const POSTER = { fetch: async () => Response.json({ items: [{ stem: "five-stones", type: "REEL", url: file, caption: "Why five?\n\nCredits:\n\nGet it. Link in bio.\n\n#A" }, { stem: "done", type: "REEL", posted: "1", url: file }] }) };
const env = { KV, POSTER, TT_CLIENT_KEY: "ck", TT_CLIENT_SECRET: "cs", ADMIN_KEY: "k" };
const info = { creator_nickname: "MyBibleLens Test", creator_username: "t", privacy_level_options: ["FOLLOWER_OF_CREATOR", "MUTUAL_FOLLOW_FRIENDS", "SELF_ONLY"], comment_disabled: false, duet_disabled: true, stitch_disabled: true, max_video_post_duration_sec: 600 };
const ok = (data) => Response.json({ data, error: { code: "ok" } }); let init, initUrl, puts = [], refreshes = 0, polls = 0;
globalThis.fetch = async (url, o = {}) => {
  url = String(url);
  if (url === file) { if (o.method === "HEAD") return new Response(null, { headers: { "content-length": String(SIZE) } }); const [a, b] = o.headers.range.match(/\d+/g).map(Number); return new Response(new Uint8Array(b - a + 1)); }
  if (url.includes("/oauth/")) assert.equal(new Request(url, o).headers.get("content-type"), "application/x-www-form-urlencoded", "TikTok refuses a charset here");
  if (url.endsWith("/oauth/token/")) { const f = new URLSearchParams(o.body), g = f.get("grant_type"); if (g === "refresh_token") { refreshes++; assert.equal(f.get("refresh_token"), "r1"); } return Response.json({ access_token: "a", refresh_token: g === "refresh_token" ? "r2" : "r1", expires_in: 7200, scope: "x" }); }
  if (url.includes("/revoke/")) return Response.json({});
  if (url.includes("/user/info/")) return ok({ user: { display_name: "MyBibleLens Test", avatar_url: "https://mybiblelens.us/android-chrome-192x192.png" } });
  if (url.includes("creator_info")) return ok(info);
  if (url.includes("/init/")) { initUrl = url; init = JSON.parse(o.body); puts = []; return ok({ publish_id: "p1", upload_url: "https://up/1" }); }
  if (url === "https://up/1") { puts.push([o.headers["content-range"], o.body.byteLength]); return new Response(null, { status: 206 }); }
  if (url.includes("/status/")) return ok({ status: ++polls % 3 ? "PROCESSING_UPLOAD" : initUrl.includes("/inbox/") ? "SEND_TO_USER_INBOX" : "PUBLISH_COMPLETE" });
  return real(url, o);
};
let jar = ""; const call = (m, p, body, h = {}) => handle(new Request("https://w" + p, { method: m, body: body && JSON.stringify(body), headers: { cookie: jar, ...h } }), env, page);
const good = { video: "five-stones", title: "hi", privacy: "SELF_ONLY" };

assert.equal(captionFor("A\n\nCredits:\n\nGet it. Link in bio."), "A\n\nGet it. Search MyBibleLens in the App Store.");
assert.throws(() => checkPost({ ...good, privacy: "" }, info), /who can view/);
assert.throws(() => checkPost({ ...good, privacy: "PUBLIC_TO_EVERYONE" }, info), /who can view/, "not offered to this account");
assert.throws(() => checkPost({ ...good, disclose: true }, info), /promotes yourself/);
assert.throws(() => checkPost({ ...good, disclose: true, branded: true }, info), /private/);
const c = checkPost({ ...good, comment: true, duet: true, disclose: true, brand: true }, info);
assert(!c.disable_comment && c.disable_duet && c.disable_stitch && c.brand_organic_toggle && !c.brand_content_toggle);
// locked for strangers: no key, no page, no API, a one-time link works once
assert.equal((await call("POST", "/ticket")).status, 401); assert.equal((await call("GET", "/api/me")).status, 401); assert.equal((await call("POST", "/api/post", good)).status, 401);
assert(!(await (await call("GET", "/")).text()).includes('<body class="in">'));
const { open } = await (await call("POST", "/ticket", null, { "x-admin-key": "k" })).json(), path = open.slice("https://w".length);
const opened = await call("GET", path); jar = opened.headers.get("set-cookie").split(";")[0]; assert(!(await call("GET", path)).headers.get("set-cookie"));
// sign-in: a made-up state is refused
assert.deepEqual(await (await call("GET", "/api/me")).json(), { connected: false });
const state = async () => new URL((await call("GET", "/login")).headers.get("location")).searchParams.get("state");
await state(); await call("GET", "/tiktok/callback?code=1&state=nope"); assert(!kv.has("tt_token"));
await call("GET", "/tiktok/callback?code=1&state=" + (await state())); assert(kv.has("tt_token"));
const first = await state(); await state(); kv.delete("tt_token"); for (const _ of [1, 2]) { await call("GET", "/tiktok/callback?code=1&state=" + first); assert(kv.has("tt_token"), "Back and a second click still sign in"); }
const me = await (await call("GET", "/api/me")).json(); assert.equal(me.creator.creator_nickname, "MyBibleLens Test"); assert(me.onlyMe); assert.deepEqual(me.videos.map((v) => v.stem), ["five-stones"]);
// the whole file goes up, in order, in pieces TikTok accepts
assert.equal((await (await call("POST", "/api/post", good)).json()).publish_id, "p1");
assert.equal(init.source_info.total_chunk_count, Math.floor(SIZE / init.source_info.chunk_size)); assert.equal(puts.length, 2); assert.equal(puts.reduce((n, p) => n + p[1], 0), SIZE); assert(puts.at(-1)[0].endsWith(`-${SIZE - 1}/${SIZE}`));
await call("POST", "/api/post", { video: "five-stones", draft: true }); assert(initUrl.includes("/inbox/")); assert(!("post_info" in init), "a draft is finished in TikTok");
// an old sign-in renews itself and keeps the new refresh token
const t = JSON.parse(kv.get("tt_token")); kv.set("tt_token", JSON.stringify({ ...t, until: 0 })); await call("GET", "/api/me"); assert.equal(refreshes, 1); assert.equal(JSON.parse(kv.get("tt_token")).refresh, "r2");
// scheduled: waits for its time, goes once, and a cancelled one never goes
assert.equal((await call("POST", "/api/post", { ...good, at: 5 })).status, 400);
const at = Date.now() + 6e4, a = (await (await call("POST", "/api/post", { ...good, at })).json()).job, b = (await (await call("POST", "/api/post", { ...good, at })).json()).job;
await call("POST", "/api/cancel", { id: b.id }); init = null; await tick(env); assert.equal(init, null); await tick(env, at + 1); assert(init); init = null; await tick(env, at + 2); assert.equal(init, null, "never twice");
assert.deepEqual(JSON.parse(kv.get("jobs")).map((j) => j.state), ["cancelled", "sent"]);
await call("POST", "/api/logout", {}); assert(!kv.has("tt_token"));
console.log("ok");
if (serve) {
  kv.delete("jobs");
  createServer(async (q, r) => {
    if (q.url === "/login") { r.writeHead(302, { location: "/tiktok/callback?code=1&state=" + (await state()) }); return r.end(); }
    const chunks = []; for await (const x of q) chunks.push(x);
    const res = await call(q.method, q.url, chunks.length ? JSON.parse(Buffer.concat(chunks)) : null);
    const to = res.headers.get("location"); r.writeHead(res.status, { "content-type": res.headers.get("content-type") || "text/plain", ...(to && { location: to.replace("https://w", "") }) }); r.end(Buffer.from(await res.arrayBuffer()));
  }).listen(8799, "127.0.0.1", () => console.log("http://localhost:8799"));
}
