// The TikTok page (poster.mybiblelens.us): sign in with TikTok, check a finished video, choose its settings, post it now
// or at a set time. Its own Worker, so nothing here can touch the Instagram poster. One TikTok account at a time.
//   POST /ticket (x-admin-key)   a one-time link that opens the page in a browser (10 minutes)
//   GET  /login, /tiktok/callback   TikTok sign-in       POST /api/post, GET /api/me, GET /api/status, POST /api/logout
// Secrets: TT_CLIENT_KEY, TT_CLIENT_SECRET, ADMIN_KEY. Bindings: KV, POSTER (the Instagram poster, for its public /plan).
// Until TikTok audits the app it only accepts "Only me" posts, from accounts set to private. Once approved, set the var TT_APPROVED to "1".

const API = "https://open.tiktokapis.com/v2";
const CHUNK = 16 * 1024 * 1024; // TikTok takes 5 to 64 MB pieces; the last piece also carries the remainder
const J = (o, status = 200, headers = {}) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });
const go = (to, headers = {}) => new Response(null, { status: 302, headers: { location: to, ...headers } });
const get = async (env, k) => JSON.parse((await env.KV.get(k)) || "null");
const put = (env, k, v, ttl) => env.KV.put(k, JSON.stringify(v), ttl ? { expirationTtl: ttl } : undefined);
const say = (m, status = 400) => Object.assign(new Error(m), { status });

// ---- TikTok ----
// TikTok calls the form "malformed" when the content type carries the charset that URLSearchParams adds, so it is set by hand.
const form = (env, path, params) => fetch(API + path, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_key: env.TT_CLIENT_KEY, client_secret: env.TT_CLIENT_SECRET, ...params }).toString() });
async function oauth(env, params) {
  const r = await (await form(env, "/oauth/token/", params)).json();
  if (!r.access_token) throw say("TikTok sign-in: " + (r.error_description || r.error || "no answer"));
  // TikTok swaps the refresh token on every use, so the newest one is always the one saved.
  await put(env, "tt_token", { access: r.access_token, refresh: r.refresh_token, until: Date.now() + (r.expires_in - 300) * 1000, scope: r.scope });
  return r.access_token;
}
// shortcut: two refreshes in the same second would clash; fine for one person, use a lock if more people sign in
async function token(env) {
  const t = await get(env, "tt_token");
  if (!t) throw say("Log in with TikTok first", 401);
  return t.until > Date.now() ? t.access : oauth(env, { grant_type: "refresh_token", refresh_token: t.refresh });
}
async function tt(env, path, body, method = "POST") {
  const r = await (await fetch(API + path, { method, headers: { authorization: `Bearer ${await token(env)}`, "content-type": "application/json; charset=UTF-8" }, body: body && JSON.stringify(body) })).json();
  if (!r.error || r.error.code !== "ok") throw say(/^unaudited_client/.test(r.error?.code) ? "TikTok only takes \"Only me\" posts from a private account until it approves this app." : `TikTok: ${(r.error && (r.error.message || r.error.code)) || "no answer"}`);
  return r.data;
}
const creator = (env) => tt(env, "/post/publish/creator_info/query/");

// The Instagram caption for TikTok, where there is no link in bio to point at. It stays editable on the page.
export const captionFor = (c) => String(c || "").replace(/^Credits:\s*$/gm, "").replace(/Link in bio\.?/gi, "Search MyBibleLens in the App Store.").replace(/\n{3,}/g, "\n\n").trim();
async function videos(env) {
  const { items = [] } = await (await env.POSTER.fetch("https://poster/plan")).json();
  return items.filter((e) => e.type === "REEL" && (!e.posted || (e.waiting || []).length)).map((e) => ({ stem: e.stem, url: e.url, title: captionFor(e.caption) }));
}

// Every choice comes from the person on the page; anything missing or not allowed for this account is refused.
export function checkPost(p, info) {
  if (!info.privacy_level_options.includes(p.privacy)) throw say("Choose who can view this video");
  if (p.disclose && !p.brand && !p.branded) throw say("You need to indicate if your content promotes yourself, a third party, or both.");
  if (p.disclose && p.branded && p.privacy === "SELF_ONLY") throw say("Branded content visibility cannot be set to private.");
  if (String(p.title || "").length > 2200) throw say("The caption is over 2,200 characters");
  return {
    title: String(p.title || ""), privacy_level: p.privacy,
    disable_comment: !p.comment || info.comment_disabled, disable_duet: !p.duet || info.duet_disabled, disable_stitch: !p.stitch || info.stitch_disabled,
    brand_organic_toggle: !!(p.disclose && p.brand), brand_content_toggle: !!(p.disclose && p.branded),
  };
}
export async function publish(env, p) {
  const v = (await videos(env)).find((x) => x.stem === p.video);
  if (!v) throw say("That video is not in the list any more");
  // A draft goes to the TikTok inbox, where the person finishes it: caption and settings are chosen there.
  const post_info = p.draft ? undefined : checkPost(p, await creator(env));
  const size = Number((await fetch(v.url, { method: "HEAD" })).headers.get("content-length"));
  if (!size) throw say("The video file could not be read");
  const count = Math.max(1, Math.floor(size / CHUNK)), chunk_size = count === 1 ? size : CHUNK;
  const d = await tt(env, p.draft ? "/post/publish/inbox/video/init/" : "/post/publish/video/init/", { post_info, source_info: { source: "FILE_UPLOAD", video_size: size, chunk_size, total_chunk_count: count } });
  for (let i = 0; i < count; i++) {
    const from = i * chunk_size, to = i === count - 1 ? size - 1 : from + chunk_size - 1;
    const part = await fetch(v.url, { headers: { range: `bytes=${from}-${to}` } });
    const body = await part.arrayBuffer();
    if (body.byteLength !== to - from + 1) throw say("The video file came back in the wrong size");
    const r = await fetch(d.upload_url, { method: "PUT", headers: { "content-type": "video/mp4", "content-range": `bytes ${from}-${to}/${size}` }, body });
    if (r.status !== 201 && r.status !== 206) throw say(`TikTok upload ${r.status}`);
  }
  return d.publish_id;
}

// ---- scheduled posts ----
const jobs = async (env) => (await get(env, "jobs")) || [];
const edit = async (env, id, change) => put(env, "jobs", (await jobs(env)).map((j) => (j.id === id ? { ...j, ...change } : j)));
export async function tick(env, now = Date.now()) {
  for (const j of (await jobs(env)).filter((x) => x.state === "waiting" && x.at <= now)) {
    await edit(env, j.id, { state: "sending" }); // marked first: a crash can miss a post but never send it twice
    try { await edit(env, j.id, { state: "sent", publish_id: await publish(env, j) }); }
    catch (e) { await edit(env, j.id, { state: "failed", error: e.message }); }
  }
}

// ---- pages ----
const cookie = (req) => ((req.headers.get("cookie") || "").match(/(?:^|; )__Host-s=([\w-]+)/) || [])[1];
export async function handle(req, env, page) {
  const u = new URL(req.url), at = `${req.method} ${u.pathname}`, home = `${u.origin}/`;
  try {
    if (at === "POST /ticket") {
      if (!env.ADMIN_KEY || req.headers.get("x-admin-key") !== env.ADMIN_KEY) return J({ error: "unauthorized" }, 401);
      const t = crypto.randomUUID();
      await env.KV.put("ticket_" + t, "1", { expirationTtl: 600 });
      return J({ open: `${u.origin}/open?t=${t}` });
    }
    if (at === "GET /open") {
      const k = "ticket_" + u.searchParams.get("t");
      if (!(await env.KV.get(k))) return go(home);
      await env.KV.delete(k);
      const s = crypto.randomUUID();
      await env.KV.put("sess_" + s, "1", { expirationTtl: 30 * 86400 });
      return go(home, { "set-cookie": `__Host-s=${s}; Path=/; Max-Age=2592000; HttpOnly; Secure; SameSite=Lax` });
    }
    const s = cookie(req), inside = !!s && !!(await env.KV.get("sess_" + s));
    if (at === "GET /") return new Response(page.replace("<body>", inside ? '<body class="in">' : "<body>"), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "DENY", "referrer-policy": "no-referrer" } });
    if (!inside) return u.pathname.startsWith("/api/") ? J({ error: "This page is locked" }, 401) : go(home);

    if (at === "GET /login") {
      if (!env.TT_CLIENT_KEY || !env.TT_CLIENT_SECRET) return go(home + "#The TikTok keys are not set yet");
      // One state per signed-in browser, good for an hour: Back, a second click or a second tab must not break the login.
      const state = (await env.KV.get("state_" + s)) || crypto.randomUUID();
      await env.KV.put("state_" + s, state, { expirationTtl: 3600 });
      return go("https://www.tiktok.com/v2/auth/authorize/?" + new URLSearchParams({ client_key: env.TT_CLIENT_KEY, scope: "user.info.basic,video.publish,video.upload", response_type: "code", redirect_uri: home + "tiktok/callback", state, disable_auto_auth: "1" }));
    }
    if (at === "GET /tiktok/callback") {
      const state = await env.KV.get("state_" + s);
      if (!state || u.searchParams.get("state") !== state) return go(home + "#That sign-in expired, try again");
      if (!u.searchParams.get("code")) return go(home + "#TikTok sign-in was cancelled");
      try { await oauth(env, { grant_type: "authorization_code", code: u.searchParams.get("code"), redirect_uri: home + "tiktok/callback" }); }
      catch (e) { return go(home + "#" + encodeURIComponent(e.message)); }
      return go(home);
    }
    if (at === "GET /api/me") {
      if (!(await env.KV.get("tt_token"))) return J({ connected: false });
      const user = (await tt(env, "/user/info/?fields=open_id,display_name,avatar_url", undefined, "GET")).user;
      return J({ connected: true, onlyMe: !env.TT_APPROVED, user, creator: await creator(env), videos: await videos(env), jobs: await jobs(env) });
    }
    if (at === "GET /api/status") return J(await tt(env, "/post/publish/status/fetch/", { publish_id: u.searchParams.get("id") }));
    if (at === "POST /api/post") {
      const p = await req.json();
      if (!p.at) return J({ publish_id: await publish(env, p) });
      if (!(p.at > Date.now())) throw say("Pick a time that has not passed yet");
      checkPost(p, await creator(env));
      const job = { ...p, id: crypto.randomUUID(), state: "waiting" };
      await put(env, "jobs", [job, ...(await jobs(env))].slice(0, 60));
      return J({ job });
    }
    if (at === "POST /api/cancel") { await edit(env, (await req.json()).id, { state: "cancelled" }); return J({ ok: true }); }
    if (at === "POST /api/logout") {
      const t = await get(env, "tt_token");
      if (t) await form(env, "/oauth/revoke/", { token: t.access });
      await env.KV.delete("tt_token");
      return J({ ok: true });
    }
    return J({ error: "not found" }, 404);
  } catch (e) { return J({ error: e.message || String(e) }, e.status || 500); }
}
