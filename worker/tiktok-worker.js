import page from "./tiktok.html";
import { handle, tick } from "./tiktok.js";
export default {
  fetch: (req, env) => handle(req, env, page),
  scheduled: (event, env, ctx) => ctx.waitUntil(tick(env)),
};
