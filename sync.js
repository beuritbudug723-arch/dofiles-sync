/**
 * DOFILES metadata sync.
 *
 * This job only consumes an authorized JSON API/feed. It does not scrape
 * websites or bypass access controls. It fails closed unless both endpoints
 * and credentials are configured.
 *
 * Expected source JSON:
 *   { "videos": [ { id, title, thumbnail, embed_url, duration, category,
 *                   tags, embedding_allowed, publication_allowed } ] }
 * or a top-level array with the same objects.
 *
 * Worker ingestion endpoint must independently authenticate the request,
 * validate permissions, and upsert into D1 without deleting existing rows.
 */
const required = ["SOURCE_API_URL", "WORKER_INGEST_URL", "WORKER_SYNC_TOKEN"];

function fail(message) {
  console.error("SYNC ERROR:", message);
  process.exit(1);
}

function allowed(value) {
  return value === true || value === 1 || value === "1";
}

async function main() {
  for (const key of required) {
    if (!process.env[key]) fail(`Missing required environment variable: ${key}`);
  }

  const sourceUrl = new URL(process.env.SOURCE_API_URL);
  const ingestUrl = new URL(process.env.WORKER_INGEST_URL);
  if (sourceUrl.protocol !== "https:" || ingestUrl.protocol !== "https:") {
    fail("Only HTTPS source and Worker URLs are allowed.");
  }

  const sourceHeaders = { accept: "application/json" };
  if (process.env.SOURCE_API_TOKEN) {
    sourceHeaders.authorization = `Bearer ${process.env.SOURCE_API_TOKEN}`;
  }

  const sourceResponse = await fetch(sourceUrl, {
    headers: sourceHeaders,
    signal: AbortSignal.timeout(30000)
  });
  if (!sourceResponse.ok) fail(`Source API returned HTTP ${sourceResponse.status}`);

  const sourceData = await sourceResponse.json();
  const rows = Array.isArray(sourceData) ? sourceData : sourceData.videos;
  if (!Array.isArray(rows)) fail('Source response must be an array or contain a "videos" array.');

  const videos = rows
    .filter((v) => v && allowed(v.embedding_allowed) && allowed(v.publication_allowed))
    .map((v) => ({
      id: String(v.id || "").trim(),
      title: String(v.title || "").trim(),
      thumbnail: String(v.thumbnail || "").trim(),
      embed_url: String(v.embed_url || v.embed || "").trim(),
      duration: v.duration == null ? "" : String(v.duration),
      category: String(v.category || "").trim(),
      tags: String(v.tags || "").trim(),
      embedding_allowed: 1,
      publication_allowed: 1
    }))
    .filter((v) =>
      v.id &&
      v.title &&
      (!v.thumbnail || /^https:\/\//i.test(v.thumbnail)) &&
      /^https:\/\//i.test(v.embed_url)
    );

  if (videos.length === 0) {
    console.log("No eligible videos found. Nothing sent; existing D1 data is untouched.");
    return;
  }

  // Dry-run is intentionally enabled in the workflow until the Worker
  // ingestion route and its token authentication have been configured.
  if (process.env.SYNC_DRY_RUN !== "false") {
    console.log(`DRY RUN: ${videos.length} eligible records validated; nothing written.`);
    console.log("Set SYNC_DRY_RUN=false only after the protected Worker ingestion endpoint is ready.");
    return;
  }

  const response = await fetch(ingestUrl, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${process.env.WORKER_SYNC_TOKEN}`
    },
    body: JSON.stringify({ videos }),
    signal: AbortSignal.timeout(60000)
  });

  const resultText = await response.text();
  if (!response.ok) fail(`Worker ingestion returned HTTP ${response.status}: ${resultText.slice(0, 500)}`);
  console.log("Worker ingestion response:", resultText.slice(0, 2000));
}

main().catch((error) => fail(error?.message || String(error)));
