/**
 * DOFILES metadata sync from public XVideos listings.
 * Dry-run is the default. D1 is written only when SYNC_DRY_RUN=false.
 */
import xvideos from "@rodrigogs/xvideos";

const REQUIRED = ["WORKER_INGEST_URL", "WORKER_SYNC_TOKEN"];
const MAX_PAGES = 10;
const MAX_VIDEOS = 500;

function fail(message) {
  console.error("SYNC ERROR:", message);
  process.exit(1);
}

function clean(value, max = 500) {
  return String(value ?? "").replace(/[\r\n\t]+/g, " ").trim().slice(0, max);
}

function normalize(row) {
  const rawId = clean(row?.videoId, 120);
  const sourceId = rawId.replace(/^video\./i, "");
  const title = clean(row?.title, 500);
  const thumbnail = clean(row?.thumbnailUrl, 2048);
  const sourceUrl = clean(row?.url, 2048);

  if (!/^[a-zA-Z0-9_-]{5,120}$/.test(sourceId)) return null;
  if (!title || !thumbnail || !sourceUrl) return null;

  try {
    const source = new URL(sourceUrl);
    if (source.protocol !== "https:" || source.hostname !== "www.xvideos.com" ||
        !source.pathname.includes("/video." + sourceId + "/")) return null;

    const image = new URL(thumbnail);
    if (image.protocol !== "https:" || !/(^|\.)xvideos-cdn\.com$/i.test(image.hostname)) return null;
  } catch {
    return null;
  }

  return {
    // Prefix prevents collisions with IDs already stored by other catalog sources.
    id: "xv_" + sourceId,
    title,
    thumbnail,
    embed_url: "https://www.xvideos.com/embedframe/" + sourceId,
    duration: clean(row?.duration, 40),
    category: "XVideos",
    tags: "",
    embedding_allowed: 1,
    publication_allowed: 1
  };
}

async function main() {
  for (const key of REQUIRED) {
    if (!process.env[key]) fail(`Missing required environment variable: ${key}`);
  }

  const ingestUrl = new URL(process.env.WORKER_INGEST_URL);
  if (ingestUrl.protocol !== "https:") fail("Worker ingest URL must use HTTPS.");

  xvideos.configure({ minRequestIntervalMs: 1500 });

  const all = [];
  const seen = new Set();
  let pagesFetched = 0;

  for (let pageNumber = 1; pageNumber <= MAX_PAGES && all.length < MAX_VIDEOS; pageNumber++) {
    const page = await xvideos.videos.fresh({ page: pageNumber });
    if (!Array.isArray(page.videos)) fail("XVideos response has no videos array.");
    pagesFetched++;

    for (const row of page.videos) {
      const video = normalize(row);
      if (video && !seen.has(video.id)) {
        seen.add(video.id);
        all.push(video);
        if (all.length >= MAX_VIDEOS) break;
      }
    }

    if (!page.hasNext()) break;
  }

  if (all.length === 0) {
    fail("No valid XVideos records. D1 was not changed.");
  }

  console.log(JSON.stringify({
    success: true,
    mode: process.env.SYNC_DRY_RUN === "false" ? "LIVE_SYNC" : "DRY_RUN",
    source: "XVideos",
    pagesFetched,
    validated: all.length,
    sample: all.slice(0, 3).map(({id,title,thumbnail,duration,embed_url}) =>
      ({id,title,thumbnail,duration,embed_url}))
  }, null, 2));

  if (process.env.SYNC_DRY_RUN !== "false") {
    console.log("DRY RUN: no data was sent to Worker; D1 remains unchanged.");
    return;
  }

  for (let i = 0; i < all.length; i += 500) {
    const response = await fetch(ingestUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${process.env.WORKER_SYNC_TOKEN}`
      },
      body: JSON.stringify({ videos: all.slice(i, i + 500) }),
      signal: AbortSignal.timeout(60000)
    });

    const responseText = await response.text();
    if (!response.ok) fail(`Worker ingestion HTTP ${response.status}: ${responseText.slice(0, 800)}`);

    let result;
    try { result = JSON.parse(responseText); } catch { fail("Worker returned invalid JSON."); }
    console.log("Worker ingestion:", JSON.stringify(result));

    if (!result.success || result.upserted !== Math.min(500, all.length - i)) {
      fail("Worker did not confirm the expected number of saved records.");
    }
  }

  console.log(`Sync complete: ${all.length} XVideos records processed.`);
}

main().catch(error => fail(error?.message || String(error)));
