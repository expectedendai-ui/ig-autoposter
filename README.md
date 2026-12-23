# ig-autoposter

A free, self-hosted Instagram auto-poster. Drop photos, reels or carousels into a GitHub folder and they post themselves on your schedule. No paid scheduling service.

It runs on two free pieces:

- **GitHub** holds your posts. A GitHub Action makes every file Instagram-ready (crops, resizes, re-encodes video) and writes `manifest.json`.
- **A Cloudflare Worker** wakes up every hour, reads the manifest, works out what is due, and publishes it through the official Instagram API.

Built by Denzel Rigaud ([@thewatercheck](https://www.instagram.com/thewatercheck/)), who runs it for two of his own Instagram accounts.

## How you schedule a post

Put files in `images/` and push.

| You add | It posts |
|---|---|
| `images/sunset.jpg` | a photo |
| `images/sunset.txt` | (optional) the caption for `sunset.jpg` |
| `images/launch.mp4` | a reel |
| `images/my-carousel/` with 2 to 10 images + `caption.txt` | one carousel, slides in filename order |
| `2026-11-03__anything.jpg` or `2026-11-03__my-carousel/` | pins that exact date |

Captions can also come from `plan.json` (`{"posts":[{"file":"sunset","date":"2026-11-03","caption":"…"}]}`) or rotate from `captions.txt` for anything without one.

## How the timing works

This is the part worth reading.

1. **Every post gets a date.** A pinned date (`YYYY-MM-DD__name`) always wins. Everything else fills the next open slot of your weekly rhythm (`CADENCE_DAYS` at `CADENCE_HOUR`), in filename order. The same files always produce the same schedule, so nothing reshuffles between runs.
2. **The hourly check.** A post is due when its date has passed, or it is today and the posting hour has arrived. If today's hour has not passed yet, today still counts as an open slot.
3. **No double posts.** Once Instagram confirms a post, its name is marked in KV storage and it is never sent again, even if the run is repeated.
4. **No flood after downtime.** Anything more than 2 days late is skipped, so an outage never dumps a week of posts at once.
5. **Self-healing.** A failed hour just retries on the next hour. The access token refreshes itself 10 days before it expires.

Pinned dates ignore the weekly rhythm, so you can post daily by pinning each day.

## Setup (about 20 minutes)

You need: a GitHub account, a free Cloudflare account, Node.js, and an Instagram **Business or Creator** account.

1. **Copy this repo** to your own GitHub (Use this template, or fork). Keep it **public**, because Instagram fetches your images from it.
2. **Make a Meta app:** at [developers.facebook.com](https://developers.facebook.com/apps) create an app, add the **Instagram** product with **Instagram Login** (the "API setup with Instagram login" flow), and note the **Instagram app ID** and **app secret**. Add your Instagram account as a tester (or take the app live).
3. **Deploy the worker:**
   ```bash
   cd worker
   npx wrangler login
   npx wrangler kv namespace create KV        # paste the id into wrangler.jsonc
   npx wrangler secret put IG_APP_ID
   npx wrangler secret put IG_APP_SECRET
   npx wrangler secret put ADMIN_KEY          # any long random string, your password for admin links
   npx wrangler deploy
   ```
   Set `GITHUB_REPO`, `TIMEZONE`, `CADENCE_DAYS` and `CADENCE_HOUR` in `wrangler.jsonc` first.
4. **Allow the login redirect:** in the Meta app's Instagram Login settings, add `https://<your-worker>.workers.dev/callback` as a valid OAuth redirect URI.
5. **Connect Instagram:** open `https://<your-worker>.workers.dev/auth` while logged into the Instagram account and approve.
6. **Turn it on:** open `https://<your-worker>.workers.dev/publish?key=<ADMIN_KEY>&enable=1`. It starts **off**, so nothing posts until you say so.

Check it any time at `/status` (account, next posts, last run, errors, recent history) and `/plan` (the full schedule).

## Handy admin links

All need `?key=<ADMIN_KEY>`:

- `/publish?dry=1`: what would post right now, without posting
- `/publish?file=<name>&probe=1`: let Instagram check one post (format, size, URL) without publishing it
- `/publish?file=<name>`: post one item right now
- `/cadence?days=1,3,5&hour=15`: change the weekly rhythm without redeploying
- `/tick`: run the hourly job now
- `/insights`: one row per post published in the last 30 days (`&days=90` for more, `&format=json` for JSON), see below
- `/account`: account-level insights as JSON (daily reach, follower count, profile views, accounts engaged for the last 30 days; the hours your followers are online; follower and engaged-audience demographics by age and gender, country and city once you have 100 followers)

## YouTube Shorts and Facebook too

`worker/more.js` sends each post on after Instagram has it. Both are optional and start **off**.

- **YouTube:** turn on the YouTube Data API v3 in a Google Cloud project, publish the app, make a Web OAuth client with the redirect URI `https://<your-worker>.workers.dev/yt/callback`, and set the secrets `YT_CLIENT_ID` and `YT_CLIENT_SECRET`. Open `/yt/auth?key=<ADMIN_KEY>`, then turn it on with `/more?key=<ADMIN_KEY>&yt=1`. Reels only: YouTube has no carousels.
- **Facebook Page:** set `FB_APP_ID` and `FB_APP_SECRET`, open `/fb/auth?key=<ADMIN_KEY>`, then `/more?key=<ADMIN_KEY>&fb=1`. The Meta app needs the use case "Manage everything on your Page" with `pages_show_list`, `pages_read_engagement`, `pages_manage_posts` and `business_management`, the redirect URI `https://<your-worker>.workers.dev/fb/callback`, and must be **published**, or only you see the posts. Allowing several Pages? Name the one to use in the `FB_PAGE` var. This only sends posts from the queue. Instagram's own sharing to Facebook does the opposite (posts made by hand, not the Worker's), so leave it on to cover both.
- `/more?key=<ADMIN_KEY>&to=yt&file=<name>&probe=1` uploads one reel as private, to look at first.

Only posts dated on or after the day you turn it on go out, never twice, and a problem there never holds up Instagram.

### Where @mybiblelens posts (2026-12-22)

"Post" means all five.

| | How | State |
|---|---|---|
| Instagram | this Worker | on |
| YouTube Shorts | this Worker | on since 2026-12-22 |
| Pinterest | Pinterest pulls from Instagram by itself | connected, up to 3 days behind |
| Facebook | this Worker (Instagram's own sharing skips posts made by a Worker) | on since 2026-12-22 |
| TikTok (@mybiblelensapp) | by hand for now; `worker/tiktok.js` (its own Worker, poster.mybiblelens.us) takes over if TikTok approves the app | sent for review 2026-12-22 |

### If posts stop: the login ended

Changing the Facebook or Instagram password, or a security check there, logs the Worker out. `/status` then shows "session has been invalidated" under `last_error`.

1. In the browser, switch Instagram to the account that posts. Any other account gets "Insufficient Developer Role".
2. Open `/auth` and click Allow. For Facebook, open `/fb/auth?key=<ADMIN_KEY>` again.
3. Nothing is lost: the hourly job retries anything due in the last 2 days.

Deploying or setting secrets for @mybiblelens: always add `-c wrangler.mybiblelens.jsonc` (or `-c wrangler.tiktok.jsonc`), or wrangler makes a new, empty Worker.

## Reading your results

The worker can also read the numbers back from Instagram, so a tool of your own (or a spreadsheet) can tell which posts worked. Nothing is cached and nothing is written to the repo: the repo is public, the numbers stay behind your admin key.

Turn it on once:

1. Deploy this version (`npx wrangler deploy` in `worker/`).
2. In the Meta app's Instagram Login settings, add the permission `instagram_business_manage_insights` next to the two it already has. An app that serves only your own accounts needs no App Review for it.
3. Open `/auth` once more so the token carries the new permission.

Then `/insights?key=<ADMIN_KEY>` returns a tab-separated table with a header row and these columns:

`job` (the file name without extension or `YYYY-MM-DD__` prefix), `posted_on`, `hours_since_post`, `views`, `reach`, `avg_watch_s`, `watch_total_s`, `sends` (shares), `saves`, `likes`, `comments`, `permalink`, `error`.

The watch-time columns are in seconds and only filled for reels. A post Instagram refuses to report on keeps its row with the reason in `error`, so one odd post never breaks the pull. Instagram's numbers can lag by up to 48 hours. Pull into a file like this:

```bash
curl -s "https://<worker>/insights?key=$ADMIN_KEY" > /tmp/insights.tsv
```

`/account?key=<ADMIN_KEY>` returns JSON. When Instagram withholds a metric (under 100 followers, or a name it no longer serves) that entry is `{"metric": ..., "error": <Instagram's message>}` and the rest still comes through.

## Big videos: host them elsewhere (queue.json)

GitHub refuses files over 100 MB, and a sharp 90 second reel is often 150 MB. Put those on any public host (a Cloudflare R2 bucket with its public URL on is free for 10 GB) and list them in `queue.json` at the repo root:

```json
{"items": [{"stem": "psalm-23", "url": "https://pub-xxxx.r2.dev/psalm-23.mp4", "type": "REEL", "caption": "…", "date": "2026-12-01"}]}
```

`prepare.py` adds them to `manifest.json` next to the files from `images/` (the stem must be unique, a pinned `date` wins, no date means the next open slot; an optional `"hour": 8` posts that item at 8:00 local instead of the cadence hour, so two items can share a date and go out morning and evening). Nothing is downloaded or re-encoded: make sure the file already meets Instagram's reel limits (MP4, H.264 High 4.1, 30 fps, AAC, 9:16, under 15 minutes). The Worker treats them like any other post.

## Limits worth knowing

- Instagram caps how many posts an account can publish through the API in 24 hours; check Meta's current limit if you post a lot.
- Feed images must be between 4:5 and 1.91:1; `prepare.py` crops to fit. Carousels take 2 to 10 slides.
- Instagram downloads your media from the public `raw.githubusercontent.com` URLs, so the repo must stay public. Don't put anything private in it.
- The schedule uses one Instagram account per worker. For a second account, deploy a second copy with its own name.

## License

MIT. Use it, change it, share it.
