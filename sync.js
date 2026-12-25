/**
 * DOFILES metadata sync from AdultEmbed's public JSON browse API.
 * AdultEmbed documents that API results contain approved, currently playable videos.
 * Its terms permit displaying videos with its embed player and metadata.
 */
const REQUIRED = ["SOURCE_API_URL", "WORKER_INGEST_URL", "WORKER_SYNC_TOKEN"];
const PAGE_SIZE = 100;
const MAX_PAGES = 5; // 500 rows per run; Worker accepts up to 500 per request.

function fail(message) {
  console.error("SYNC ERROR:", message);
  process.exit(1);
}

function text(value) {
  return String(value ?? "").trim();
}

function names(value) {
  if (!Array.isArray(value)) return text(value);
  return value.map(item => typeof item === "string" ? item : item?.name || item?.slug || "")
    .filter(Boolean).join(", ");
}

function normalize(row) {
  if (!row || row.id == null || !row.title) return null;

  const id = text(row.id);
  const embedUrl = `https://adultembed.com/player/embed/${encodeURIComponent(id)}/`;
  const thumbnail = text(row.thumbnail);

  if (!/^[a-zA-Z0-9_-]+$/.test(id)) return null;
  if (thumbnail && !/^https:\/\//i.test(thumbnail)) return null;

  return {
    id,
    title: text(row.title),
    thumbnail,
    embed_url: embedUrl,
    duration: text(row.duration || row.duration_seconds || ""),
    category: names(row.categories || row.category),
    tags: names(row.tags),
    // AdultEmbed states its public API only returns approved, playable videos.
    embedding_allowed: 1,
    publication_allowed: 1
  };
}

async function getJson(url, headers) {
  const response = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(30000)
  });
  if (!response.ok) fail(`Source API returned HTTP ${response.status}: ${url}`);
  return response.json();
}

async function main() {
  for (const key of REQUIRED) {
    if (!process.env[key]) fail(`Missing required environment variable: ${key}`);
  }

  const sourceUrl = new URL(process.env.SOURCE_API_URL);
  const ingestUrl = new URL(process.env.WORKER_INGEST_URL);
  if (sourceUrl.protocol !== "https:" || ingestUrl.protocol !== "https:") {
    fail("Only HTTPS source and Worker URLs are allowed.");
  }
  if (sourceUrl.hostname !== "adultembed.com") {
    fail("This sync adapter is configured for the official adultembed.com API only.");
  }

  const sourceHeaders = { accept: "application/json" };
  if (process.env.SOURCE_API_TOKEN) {
    sourceHeaders.authorization = `Bearer ${process.env.SOURCE_API_TOKEN}`;
  }

  const all = [];
  const seen = new Set();

  for (let page = 1; page <= MAX_PAGES; page++) {
    const pageUrl = new URL(sourceUrl);
    pageUrl.searchParams.set("page", String(page));
    pageUrl.searchParams.set("page_size", String(PAGE_SIZE));
    pageUrl.searchParams.set("sort", "newest");
    pageUrl.searchParams.set("orientation", "all");

    const data = await getJson(pageUrl, sourceHeaders);
    const rows = data.results;
    if (!Array.isArray(rows)) fail('AdultEmbed response has no "results" array.');

    for (const row of rows) {
      const video = normalize(row);
      if (video && !seen.has(video.id)) {
        seen.add(video.id);
        all.push(video);
      }
    }

    if (rows.length < PAGE_SIZE) break;
  }

  if (all.length === 0) {
    console.log("No eligible videos found. D1 was not changed.");
    return;
  }

  if (process.env.SYNC_DRY_RUN !== "false") {
    console.log(`DRY RUN: ${all.length} AdultEmbed records validated; nothing written.`);
    console.log("The existing D1 catalog remains unchanged.");
    return;
  }

  for (let i = 0; i < all.length; i += 500) {
    const batch = all.slice(i, i + 500);
    const response = await fetch(ingestUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${process.env.WORKER_SYNC_TOKEN}`
      },
      body: JSON.stringify({ videos: batch }),
      signal: AbortSignal.timeout(60000)
    });

    const resultText = await response.text();
    if (!response.ok) {
      fail(`Worker ingestion returned HTTP ${response.status}: ${resultText.slice(0, 500)}`);
    }
    console.log("Worker ingestion:", resultText.slice(0, 1500));
  }

  console.log(`Sync complete: ${all.length} records processed.`);
}

main().catch(error => fail(error?.message || String(error)));
