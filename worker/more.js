// The same posts on YouTube Shorts and a Facebook Page, after Instagram has them. Each is optional and starts OFF.
//   GET /yt/auth?key=…            connect a YouTube channel      GET /fb/auth?key=…   connect a Facebook Page
//   GET /more?key=…               what is connected and on
//   GET /more?key=…&yt=1|0&fb=1|0 turn each on or off (only posts dated today or later go out)
//   GET /more?key=…&to=yt|fb&file=<stem>[&probe=1]   send one now (probe = private on YouTube, unpublished on Facebook)
// Secrets: YT_CLIENT_ID, YT_CLIENT_SECRET, FB_APP_ID, FB_APP_SECRET. Vars: FOOTER, FOOTER_TAGS, SITE (all optional).

const FB = "https://graph.facebook.com";
const jget = async (url) => (await fetch(url)).json();
// business_management: without it Facebook hides a Page that a business portfolio owns. Only the Page's own token is kept.
const FB_SCOPE = "pages_show_list,pages_read_engagement,pages_manage_posts,business_management";
const form = (o) => new URLSearchParams(o);
const jpost = async (url, params) => (await fetch(url, { method: "POST", body: form(params) })).json();
const isVideo = (u) => /\.(mp4|mov|m4v)(\?|$)/i.test(u || "");
export const NAMES = { yt: "YouTube", fb: "Facebook" };

// The Instagram caption, reworded for a place where links work: title from its first line, tags together, links last.
export function textFor(caption, env = {}) {
  const lines = String(caption || "").split("\n");
  const tags = [...(env.FOOTER_TAGS || "").split(/\s+/), ...(caption.match(/(?<=^|\s)#[\p{L}\p{N}_]+/gu) || [])].filter(Boolean);
  const seen = new Set();
  const uniq = tags.filter((t) => !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase()));
  let title = (lines.find((l) => l.trim()) || "").replace(/[<>]/g, "").trim();
  if (title.length > 100) title = title.slice(0, 100).replace(/\s+\S*$/, "");
  let body = lines.filter((l) => !/^\s*(#[\p{L}\p{N}_]+\s*)+$/u.test(l)).join("\n").replace(/\n{3,}/g, "\n\n").trim();
  if (env.SITE) body = body.replace(/Link in bio\.?/gi, env.SITE);
  return { title, text: [body, uniq.join(" "), env.FOOTER].filter(Boolean).join("\n\n").replace(/[<>]/g, "") };
}

// ---- YouTube ----
async function ytToken(env) {
  const refresh_token = await env.KV.get("yt_token");
  if (!refresh_token) throw new Error("YouTube not connected: open /yt/auth");
  const r = await jpost("https://oauth2.googleapis.com/token", { client_id: env.YT_CLIENT_ID, client_secret: env.YT_CLIENT_SECRET, refresh_token, grant_type: "refresh_token" });
  if (!r.access_token) throw new Error("YouTube sign-in expired, open /yt/auth again: " + (r.error_description || r.error));
  return r.access_token;
}
async function toYouTube(env, e, probe) {
  const token = await ytToken(env);
  const src = await fetch(e.url);
  const size = Number(src.headers.get("content-length"));
  if (!src.ok || !size) throw new Error(`video file ${src.status}, size ${size}`);
  const { title, text } = textFor(e.caption, env);
  const privacyStatus = probe ? "private" : "public";
  const start = await fetch("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json; charset=utf-8", "x-upload-content-type": "video/mp4", "x-upload-content-length": String(size) },
    body: JSON.stringify({ snippet: { title, description: text, categoryId: "27" }, status: { privacyStatus, selfDeclaredMadeForKids: false } }),
  });
  const to = start.headers.get("location");
  if (!start.ok || !to) { await src.body.cancel(); throw new Error(`YouTube start ${start.status}: ${(await start.text()).slice(0, 300)}`); }
  // Streamed straight through: the Worker never holds the video in memory.
  const pipe = new FixedLengthStream(size);
  const [r] = await Promise.all([fetch(to, { method: "PUT", headers: { "content-type": "video/mp4" }, body: pipe.readable }), src.body.pipeTo(pipe.writable)]);
  const v = await r.json();
  if (!v.id) throw new Error(`YouTube upload ${r.status}: ${JSON.stringify(v).slice(0, 300)}`);
  const got = v.status && v.status.privacyStatus;
  return { id: v.id, link: `https://www.youtube.com/shorts/${v.id}`, note: got && got !== privacyStatus ? `YouTube made it ${got}, not ${privacyStatus}` : undefined };
}

// ---- Facebook Page ----
async function toFacebook(env, e, probe) {
  const page = JSON.parse((await env.KV.get("fb_page")) || "null");
  if (!page) throw new Error("Facebook not connected: open /fb/auth");
  const access_token = page.token, published = probe ? "false" : "true", { text } = textFor(e.caption, env);
  const ok = (r) => { if (!r.id) throw new Error("Facebook: " + JSON.stringify(r).slice(0, 300)); return r; };
  let id;
  // /videos rather than /video_reels: the reels call refuses anything over 90 seconds.
  if (isVideo(e.url)) id = ok(await jpost(`${FB}/${page.id}/videos`, { file_url: e.url, description: text, published, access_token })).id;
  else {
    const media = [];
    for (const url of e.children || [e.url]) media.push({ media_fbid: ok(await jpost(`${FB}/${page.id}/photos`, { url, published: "false", access_token })).id });
    if (probe) return { id: media[0].media_fbid, note: "Facebook accepted it; nothing was posted" };
    id = ok(await jpost(`${FB}/${page.id}/feed`, { message: text, attached_media: JSON.stringify(media), access_token })).id;
  }
  return { id, link: `https://www.facebook.com/${id}` };
}

// ---- who still needs it ----
// Only after Instagram has the post, only from the day it was turned on, and never more than 2 days late.
export const wants = (to, e, since, oldest) => !!since && !!e.posted && !!e.date && e.date >= since && e.date >= oldest && (to !== "yt" || isVideo(e.url));
export async function pending(env, items, oldest) {
  const out = [];
  for (const to of Object.keys(NAMES)) {
    const since = await env.KV.get(to + "_since");
    for (const e of items) if (wants(to, e, since, oldest) && !(await env.KV.get(`${to}_posted_${e.stem}`))) out.push({ to, e });
  }
  return out;
}
export async function send(env, to, e, probe, log) {
  if (!probe && (await env.KV.get(`${to}_posted_${e.stem}`))) return { to, stem: e.stem, skipped: "already posted" };
  if (to === "yt" && !isVideo(e.url)) return { to, stem: e.stem, error: "YouTube takes videos only" };
  try {
    const r = await (to === "yt" ? toYouTube : toFacebook)(env, e, probe);
    if (!probe) await env.KV.put(`${to}_posted_${e.stem}`, r.id);
    if (!probe) await log.ok(`${NAMES[to]} ${e.stem} published${r.note ? " (" + r.note + ")" : ""}`, r.link);
    return { to, stem: e.stem, probe, ...r };
  } catch (err) { await log.fail(`${to}:${e.stem}`, err); return { to, stem: e.stem, error: String(err.message || err) }; }
}

// ---- sign-in ----
const LOGIN = {
  yt: (env, redirect_uri, state) => "https://accounts.google.com/o/oauth2/v2/auth?" + form({ client_id: env.YT_CLIENT_ID, redirect_uri, state, response_type: "code", access_type: "offline", prompt: "consent", scope: "https://www.googleapis.com/auth/youtube.upload" }),
  fb: (env, redirect_uri, state) => "https://www.facebook.com/dialog/oauth?" + form({ client_id: env.FB_APP_ID, redirect_uri, state, response_type: "code", auth_type: "rerequest", scope: FB_SCOPE }),
};
const back = (req, to) => new URL(`/${to}/callback`, req.url).toString();
export async function loginUrl(env, req, to) {
  if (!(to === "yt" ? env.YT_CLIENT_ID && env.YT_CLIENT_SECRET : env.FB_APP_ID && env.FB_APP_SECRET)) throw new Error(`the ${NAMES[to]} app secrets are not set yet`);
  const state = crypto.randomUUID();
  await env.KV.put(`${to}_state`, state, { expirationTtl: 900 });
  return LOGIN[to](env, back(req, to), state);
}
// The one-time state proves this came from a /auth opened with the admin key, so a stranger cannot connect an account.
export async function finishLogin(env, req, to) {
  const q = new URL(req.url).searchParams, state = await env.KV.get(`${to}_state`);
  if (!state || q.get("state") !== state) throw new Error("this sign-in link expired, start again");
  await env.KV.delete(`${to}_state`);
  if (!q.get("code")) throw new Error("sign-in was cancelled");
  if (to === "yt") {
    const r = await jpost("https://oauth2.googleapis.com/token", { client_id: env.YT_CLIENT_ID, client_secret: env.YT_CLIENT_SECRET, code: q.get("code"), grant_type: "authorization_code", redirect_uri: back(req, to) });
    if (!r.refresh_token) throw new Error("Google gave no lasting sign-in: " + (r.error_description || r.error || "no refresh token"));
    if (!String(r.scope).includes("youtube.upload")) throw new Error("the upload permission was left unticked, start again and tick it");
    await env.KV.put("yt_token", r.refresh_token);
    return "your YouTube channel";
  }
  const app = { client_id: env.FB_APP_ID, client_secret: env.FB_APP_SECRET };
  const short = await jpost(`${FB}/oauth/access_token`, { ...app, redirect_uri: back(req, to), code: q.get("code") });
  if (!short.access_token) throw new Error("Facebook: " + JSON.stringify(short.error || short).slice(0, 300));
  const long = await jpost(`${FB}/oauth/access_token`, { ...app, grant_type: "fb_exchange_token", fb_exchange_token: short.access_token });
  if (!long.access_token) throw new Error("Facebook: " + JSON.stringify(long.error || long).slice(0, 300));
  const fields = "id,name,access_token", access_token = long.access_token;
  let pages = (await jget(`${FB}/me/accounts?` + form({ fields, access_token }))).data || [], why = "";
  if (!pages.length) {
    // A Page owned by a business portfolio is often missing from that list, but the token still names the Pages that were ticked.
    const t = (await jget(`${FB}/debug_token?` + form({ input_token: access_token, access_token: `${env.FB_APP_ID}|${env.FB_APP_SECRET}` }))).data || {};
    const ids = [...new Set((t.granular_scopes || []).filter((g) => g.scope.startsWith("pages_")).flatMap((g) => g.target_ids || []))];
    const found = await Promise.all(ids.map((id) => jget(`${FB}/${id}?` + form({ fields, access_token }))));
    pages = found.filter((p) => p.access_token);
    why = ` (permissions given: ${(t.scopes || []).join(", ") || "none"}; Pages ticked: ${ids.length}${found.find((p) => p.error) ? "; " + found.find((p) => p.error).error.message : ""})`;
  }
  const named = pages.filter((p) => p.name === env.FB_PAGE);
  if (named.length) pages = named; // several Pages allowed: use the one set in the config
  if (pages.length !== 1) throw new Error(pages.length ? `pick exactly one Page when Facebook asks (you picked ${pages.map((p) => p.name).join(", ")})` : "no Facebook Page was picked; a personal profile will not work" + why);
  await env.KV.put("fb_page", JSON.stringify({ id: pages[0].id, name: pages[0].name, token: pages[0].access_token }));
  return `the Facebook Page "${pages[0].name}"`;
}
export async function moreStatus(env) {
  const page = JSON.parse((await env.KV.get("fb_page")) || "null");
  return {
    youtube: { connected: !!(await env.KV.get("yt_token")), on_since: await env.KV.get("yt_since") },
    facebook: { connected: !!page, page: page && page.name, on_since: await env.KV.get("fb_since") },
  };
}
