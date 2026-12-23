// node more.test.mjs : posts go to fake YouTube and Facebook servers, never the real ones.
import assert from "node:assert";
import { textFor, wants, pending, send, loginUrl, finishLogin } from "./more.js";
const kv = new Map(), KV = { get: async (k) => kv.get(k) ?? null, put: async (k, v) => void kv.set(k, v), delete: async (k) => void kv.delete(k) };
const env = { KV, YT_CLIENT_ID: "a", YT_CLIENT_SECRET: "b", FB_APP_ID: "c", FB_APP_SECRET: "d", SITE: "https://site/", FOOTER_TAGS: "#A #B", FOOTER: "Website: https://site/" };
const cap = "Ruth 1:16 explained: why?\n\nBody. Link in bio.\n\n#b #Ruth";
assert.deepEqual(textFor(cap, env), { title: "Ruth 1:16 explained: why?", text: "Ruth 1:16 explained: why?\n\nBody. https://site/\n\n#A #B #Ruth\n\nWebsite: https://site/" });
assert(textFor("word ".repeat(40)).title.length <= 100);
const reel = { stem: "r", url: "https://x/r.mp4", caption: cap, date: "2026-12-22", posted: "1" }, car = { ...reel, stem: "c", url: "https://x/1.jpg", children: ["https://x/1.jpg", "https://x/2.jpg"] };
assert(wants("yt", reel, "2026-12-22", "2026-12-20") && wants("fb", car, "2026-12-22", "2026-12-20"));
assert(!wants("yt", car, "2026-12-22", "2026-12-20"), "no carousels on YouTube");
assert(!wants("yt", reel, null, "2026-12-20"), "off means off");
assert(!wants("yt", reel, "2026-12-23", "2026-12-20"), "nothing from before it was turned on");
assert(!wants("yt", { ...reel, posted: null }, "2026-12-22", "2026-12-20"), "Instagram first");
assert(!wants("yt", reel, "2026-12-01", "2026-12-23"), "never late");
globalThis.FixedLengthStream = class extends TransformStream { constructor() { super(); } };
const calls = []; let fail = false, hidden = null, two = false, video;
globalThis.fetch = async (url, o = {}) => {
  url = String(url); const body = o.body instanceof URLSearchParams ? Object.fromEntries(o.body) : o.body; calls.push({ url, body });
  if (url.endsWith("r.mp4")) return new Response("VIDEO", { headers: { "content-length": "5" } });
  if (url.includes("oauth2.googleapis")) return Response.json({ access_token: "t", refresh_token: "keep", scope: "x/youtube.upload" });
  if (url.includes("uploadType=resumable")) { video = JSON.parse(o.body); return fail ? new Response("no", { status: 403 }) : new Response("", { headers: { location: "https://up/1" } }); }
  if (url === "https://up/1") { assert.equal(await new Response(o.body).text(), "VIDEO"); return Response.json({ id: "yt1", status: { privacyStatus: video.status.privacyStatus } }); }
  if (url.includes("/me/accounts") && two) return Response.json({ data: [{ id: "o", name: "Other", access_token: "ot" }, { id: "m", name: "Mine", access_token: "mt" }] });
  if (url.includes("/me/accounts") && hidden) return Response.json({ data: [] });
  if (url.includes("/debug_token")) return Response.json({ data: { scopes: ["pages_show_list"], granular_scopes: [{ scope: "pages_show_list", target_ids: hidden }, { scope: "pages_manage_posts", target_ids: hidden }] } });
  if (url.includes("/biz?")) return Response.json({ id: "biz", name: "Business Page", access_token: "bt" });
  if (url.includes("/me/accounts")) return Response.json({ data: [{ id: "p", name: "Page", access_token: "pt" }] });
  if (url.includes("oauth/access_token")) return Response.json({ access_token: "ut" });
  return Response.json({ id: "fb" + calls.length });
};
const log = { ok: async () => {}, fail: async () => {} };
// sign-in: a made-up state is refused, the real one works once
const req = (p) => ({ url: "https://w" + p });
for (const to of ["yt", "fb"]) {
  const state = new URL(await loginUrl(env, req(`/${to}/auth`), to)).searchParams.get("state");
  await assert.rejects(finishLogin(env, req(`/${to}/callback?code=1&state=nope`), to));
  await finishLogin(env, req(`/${to}/callback?code=1&state=${state}`), to);
  await assert.rejects(finishLogin(env, req(`/${to}/callback?code=1&state=${state}`), to));
}
// a Page Facebook leaves out of the list is still found from the login itself, and no Page at all is still refused
const fbLogin = async () => finishLogin(env, req(`/fb/callback?code=1&state=${new URL(await loginUrl(env, req("/fb/auth"), "fb")).searchParams.get("state")}`), "fb");
const listed = kv.get("fb_page");
hidden = ["biz"]; await fbLogin(); assert.equal(JSON.parse(kv.get("fb_page")).id, "biz");
hidden = []; await assert.rejects(fbLogin(), /Pages ticked: 0/);
// two Pages allowed: only the one named in FB_PAGE is used, never a guess
two = true; hidden = null; await assert.rejects(fbLogin(), /exactly one/);
env.FB_PAGE = "Nope"; await assert.rejects(fbLogin(), /exactly one/);
env.FB_PAGE = "Mine"; await fbLogin(); assert.equal(JSON.parse(kv.get("fb_page")).id, "m"); delete env.FB_PAGE; two = false;
hidden = null; kv.set("fb_page", listed);
assert.equal((await pending(env, [reel, car], "2026-12-20")).length, 0, "connected is not on");
kv.set("yt_since", "2026-12-22"); kv.set("fb_since", "2026-12-22");
assert.equal((await pending(env, [reel, car], "2026-12-20")).length, 3);
fail = true; assert((await send(env, "yt", reel, false, log)).error); assert(!kv.has("yt_posted_r"), "a failure is retried");
fail = false; assert.equal((await send(env, "yt", reel, true, log)).id, "yt1"); assert.equal(video.status.privacyStatus, "private"); assert(!kv.has("yt_posted_r"), "a probe does not count");
await send(env, "yt", reel, false, log); assert.equal(video.status.privacyStatus, "public");
assert((await send(env, "yt", reel, false, log)).skipped, "never twice");
await send(env, "fb", reel, false, log); assert(calls.at(-1).url.endsWith("/p/videos"));
await send(env, "fb", car, false, log); assert.equal(JSON.parse(calls.at(-1).body.attached_media).length, 2);
assert.equal((await pending(env, [reel, car], "2026-12-20")).length, 0);
console.log("ok");
