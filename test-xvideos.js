/**
 * Read-only XVideos metadata diagnostic.
 * Prints the actual field names and safe identifiers from up to 3 items.
 * Does not send data to Worker and never changes D1.
 */
import xvideos from "@rodrigogs/xvideos";

function clean(value, max = 300) {
  return String(value ?? "").replace(/[\\r\\n\\t]+/g, " ").trim().slice(0, max);
}

async function main() {
  xvideos.configure({ minRequestIntervalMs: 1500 });
  const page = await xvideos.videos.fresh({ page: 1 });

  if (!Array.isArray(page.videos)) {
    throw new Error("Response tidak memiliki array videos.");
  }

  const samples = page.videos.slice(0, 3).map((item) => ({
    keys: Object.keys(item || {}),
    videoId: clean(item?.videoId, 100),
    id: clean(item?.id, 100),
    url: clean(item?.url, 500),
    thumbnailUrl: clean(item?.thumbnailUrl, 500),
    thumbnail: clean(item?.thumbnail, 500),
    titlePresent: Boolean(item?.title),
    duration: clean(item?.duration, 50)
  }));

  console.log(JSON.stringify({
    success: page.videos.length > 0,
    mode: "READ_ONLY_DIAGNOSTIC",
    fetched: page.videos.length,
    hasNextPage: page.hasNext(),
    samples
  }, null, 2));
}

main().catch((error) => {
  console.error("XVIDEOS DIAGNOSTIC FAILED:", error?.message || String(error));
  process.exit(1);
});
