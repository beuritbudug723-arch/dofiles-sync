const CONFIG = {
  PAGE_SIZE: 20,
  MAX_PAGE_SIZE: 50,
  SYNC_MAX_VIDEOS: 500,
  SYNC_BATCH_SIZE: 50,
  WARM_BATCH_SIZE: 700,
  WARM_CACHE_TTL: 2592000
};

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
      "Cache-Control": "public, max-age=60",
      ...extraHeaders
    }
  });
}

function privateJson(data, status = 200) {
  return json(data, status, {
    "Cache-Control": "no-store"
  });
}

const CATALOG_VERSION_KEY = "dofiles:catalog-cache-version";

function isCatalogCacheRequest(request) {
  const path = new URL(request.url).pathname;
  return path === "/" || path === "/catalog" || path === "/latest" || path === "/categories";
}

async function getCatalogCacheVersion(env) {
  if (!env.CACHE) return "0";
  try {
    return (await env.CACHE.get(CATALOG_VERSION_KEY, "text")) || "0";
  } catch {
    return "0";
  }
}

async function invalidateCatalogCaches(env) {
  if (!env.CACHE) return false;
  try {
    await env.CACHE.put(CATALOG_VERSION_KEY, Date.now().toString());
    return true;
  } catch (error) {
    console.log("Catalog cache invalidation failed:", error.message);
    return false;
  }
}

function publicCacheKey(request, catalogVersion = "0") {
  const url = new URL(request.url);
  url.searchParams.sort();
  const version = isCatalogCacheRequest(request) ? ":cv" + catalogVersion : "";
  return "dofiles:v1:" + url.pathname + version + (url.search ? url.search : "");
}

async function getPublicCache(request, env, ttlSeconds) {
  const catalogVersion = isCatalogCacheRequest(request)
    ? await getCatalogCacheVersion(env)
    : "0";
  const key = publicCacheKey(request, catalogVersion);
  const url = new URL(request.url);
  if (isCatalogCacheRequest(request)) url.searchParams.set("__cv", catalogVersion);
  url.searchParams.sort();
  const localKey = new Request(url.toString(), { method: "GET" });

  // Uji cache bersama terlebih dahulu agar KV-HIT dapat terlihat.
  if (env.CACHE) {
    try {
      const cachedText = await env.CACHE.get(key, "text");
      if (cachedText !== null) {
        const response = new Response(cachedText, {
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
            "Access-Control-Allow-Headers": "Content-Type, Authorization",
            "Cache-Control": "public, max-age=" + ttlSeconds,
            "X-Dofiles-Cache": "KV-HIT"
          }
        });

        try {
          await caches.default.put(localKey, response.clone());
        } catch {
          // Cache lokal hanya optimasi tambahan.
        }

        return response;
      }
    } catch {
      // KV gagal tidak boleh menghentikan endpoint; lanjutkan ke cache lokal.
    }
  }

  try {
    const local = await caches.default.match(localKey);
    if (local) {
      const headers = new Headers(local.headers);
      headers.set("X-Dofiles-Cache", "LOCAL-HIT");

      // Jika cache lokal ditemukan tetapi KV kosong, isi KV dari salinan
      // cache lokal agar permintaan berikutnya dapat menjadi KV-HIT.
      if (env.CACHE) {
        try {
          console.log("KV BACKFILL START:", key);
          const localBody = await local.clone().text();
          await env.CACHE.put(key, localBody, {
            expirationTtl: Math.max(60, ttlSeconds)
          });
          console.log("KV BACKFILL SUCCESS:", key);
          headers.set("X-Dofiles-KV", "BACKFILL-SUCCESS");
        } catch (error) {
          const message = error && error.message ? error.message : String(error);
          console.error("KV BACKFILL FAILED:", { key, message });
          headers.set("X-Dofiles-KV", "BACKFILL-FAILED");
        }
      } else {
        headers.set("X-Dofiles-KV", "BINDING-MISSING");
      }

      return new Response(local.body, {
        status: local.status,
        statusText: local.statusText,
        headers
      });
    }
  } catch {
    // Lanjutkan ke D1.
  }

  return null;
}
async function storePublicCache(request, env, response, ttlSeconds) {
  if (!response.ok) return response;

  const catalogVersion = isCatalogCacheRequest(request)
    ? await getCatalogCacheVersion(env)
    : "0";
  const key = publicCacheKey(request, catalogVersion);
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "public, max-age=" + ttlSeconds);
  headers.set("X-Dofiles-Cache", "D1-MISS");

  const body = await response.clone().text();

  const localUrl = new URL(request.url);
  if (isCatalogCacheRequest(request)) localUrl.searchParams.set("__cv", catalogVersion);
  localUrl.searchParams.sort();
  const localKey = new Request(localUrl.toString(), { method: "GET" });

  try {
    await caches.default.put(localKey, new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers
    }));
  } catch (error) {
    console.log("LOCAL CACHE PUT FAILED:", error && error.message ? error.message : String(error));
  }

  if (!env.CACHE) {
    console.log("KV PUT SKIPPED: CACHE binding tidak tersedia. Key:", key);
    headers.set("X-Dofiles-KV", "BINDING-MISSING");
  } else {
    try {
      console.log("KV PUT START:", key);
      await env.CACHE.put(key, body, {
        expirationTtl: Math.max(60, ttlSeconds)
      });
      console.log("KV PUT SUCCESS:", key);
      headers.set("X-Dofiles-KV", "PUT-SUCCESS");
    } catch (error) {
      const message = error && error.message ? error.message : String(error);
      console.error("KV PUT FAILED:", { key, message });
      headers.set("X-Dofiles-KV", "PUT-FAILED");
    }
  }

  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

async function warmVideoDetailCache(request, env, videos, ttlSeconds = 3600) {
  try {
    await Promise.all(videos.map(async video => {
      // Gunakan URL detail bersih agar parameter katalog (mis. utm_source)
      // tidak membuat cache detail berbeda dari URL yang dipakai pengunjung.
      const detailUrl = new URL("/video", new URL(request.url).origin);
      detailUrl.searchParams.set("id", video.id);

      const body = JSON.stringify({
        success: true,
        video: formatVideo(video)
      });

      const headers = {
        "Content-Type": "application/json; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Authorization",
        "Cache-Control": "public, max-age=" + ttlSeconds
      };

      const detailRequest = new Request(detailUrl.toString(), { method: "GET" });

      // Simpan ke cache lokal sebagai optimasi di lokasi edge saat ini.
      try {
        await caches.default.put(
          detailRequest,
          new Response(body, { status: 200, headers })
        );
      } catch {
        // Lanjutkan mencoba menyimpan ke KV.
      }

      // Simpan juga ke KV agar detail tersedia lintas lokasi Cloudflare.
      if (env.CACHE) {
        try {
          await env.CACHE.put(
            publicCacheKey(detailRequest),
            body,
            { expirationTtl: Math.max(60, ttlSeconds) }
          );
        } catch {
          // Kegagalan KV tidak boleh menggagalkan pemuatan katalog.
        }
      }
    }));
  } catch {
    // Cache detail gagal tidak boleh menggagalkan katalog.
  }
}

const WARM_STATE_KEY = "dofiles:warm-all:state";

async function runAutomaticWarm(env) {
  if (!env.DB || !env.CACHE) {
    console.log("Automatic KV warm skipped: DB or CACHE binding missing.");
    return;
  }

  let state;
  try {
    state = await env.CACHE.get(WARM_STATE_KEY, "json");
  } catch (error) {
    console.log("Cannot read warm state:", error.message);
    return;
  }

  state = state && Number.isFinite(Number(state.offset))
    ? state
    : { offset: 0, completed: false };

  if (state.completed) {
    console.log("Automatic KV warm already completed.");
    return;
  }

  const offset = Math.max(0, Number(state.offset) || 0);
  const batchSize = CONFIG.WARM_BATCH_SIZE;

  try {
    const result = await env.DB.prepare(`
      SELECT
        id,
        title,
        thumbnail,
        duration,
        category,
        tags,
        embed_url
      FROM videos
      WHERE ${VIDEO_FILTER}
      ORDER BY created_at DESC, rowid DESC
      LIMIT ? OFFSET ?
    `).bind(batchSize, offset).all();

    const videos = result.results || [];
    if (videos.length === 0) {
      await env.CACHE.put(WARM_STATE_KEY, JSON.stringify({
        offset,
        completed: true,
        completedAt: new Date().toISOString()
      }));
      console.log("Automatic KV warm completed at offset", offset);
      return;
    }

    // 700 detail keys per day stays below the Workers KV Free write allowance
    // of 1,000 writes/day, leaving room for normal catalog traffic and state.
    for (let i = 0; i < videos.length; i += 40) {
      const batch = videos.slice(i, i + 40);
      await Promise.all(batch.map(video => {
        const detailUrl = new URL("https://cache.invalid/video");
        detailUrl.searchParams.set("id", video.id);
        const key = publicCacheKey(new Request(detailUrl.toString()));
        const body = JSON.stringify({
          success: true,
          video: formatVideo(video)
        });
        return env.CACHE.put(key, body, {
          expirationTtl: CONFIG.WARM_CACHE_TTL
        });
      }));
    }

    const nextOffset = offset + videos.length;
    const completed = videos.length < batchSize;
    await env.CACHE.put(WARM_STATE_KEY, JSON.stringify({
      offset: nextOffset,
      completed,
      updatedAt: new Date().toISOString(),
      completedAt: completed ? new Date().toISOString() : null
    }));

    console.log("Automatic KV warm batch complete:", {
      cached: videos.length,
      nextOffset,
      completed
    });
  } catch (error) {
    console.log("Automatic KV warm failed; cursor unchanged:", error.message);
  }
}

const VIDEO_FILTER = `
  embedding_allowed = 1
  AND publication_allowed = 1
  AND embed_url IS NOT NULL
  AND embed_url != ''
`;

function formatVideo(video) {
  return {
    id: video.id,
    title: video.title,
    thumbnail: video.thumbnail,
    duration: video.duration,
    category: video.category,
    tags: video.tags,
    embed: video.embed_url
  };
}

function isAllowed(value) {
  return value === true || value === 1 || value === "1";
}

function validHttpsUrl(value) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

function cleanText(value, maxLength) {
  return String(value ?? "").trim().slice(0, maxLength);
}

function normalizeVideo(row) {
  if (!row || typeof row !== "object") return null;

  if (!isAllowed(row.embedding_allowed) || !isAllowed(row.publication_allowed)) {
    return null;
  }

  const video = {
    id: cleanText(row.id, 120),
    title: cleanText(row.title, 500),
    thumbnail: cleanText(row.thumbnail, 2048),
    duration: cleanText(row.duration, 40),
    category: cleanText(row.category, 120),
    tags: cleanText(row.tags, 1000),
    embed_url: cleanText(row.embed_url || row.embed, 2048)
  };

  if (!/^[a-zA-Z0-9_-]+$/.test(video.id)) return null;
  if (!video.title || !video.embed_url) return null;
  if (!validHttpsUrl(video.embed_url)) return null;
  if (video.thumbnail && !validHttpsUrl(video.thumbnail)) return null;

  return video;
}

async function handleSync(request, env) {
  if (!env.SYNC_SECRET) {
    return privateJson({
      success: false,
      message: "Secret Worker SYNC_SECRET belum diatur"
    }, 500);
  }

  const authorization = request.headers.get("Authorization") || "";
  const expected = "Bearer " + env.SYNC_SECRET;

  if (authorization !== expected) {
    return privateJson({
      success: false,
      message: "Token sinkronisasi tidak valid"
    }, 401);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return privateJson({
      success: false,
      message: "Body harus berupa JSON yang valid"
    }, 400);
  }

  const rows = Array.isArray(body) ? body : body?.videos;

  if (!Array.isArray(rows) || rows.length === 0) {
    return privateJson({
      success: false,
      message: "Data videos kosong atau format tidak valid"
    }, 400);
  }

  if (rows.length > CONFIG.SYNC_MAX_VIDEOS) {
    return privateJson({
      success: false,
      message: "Maksimal " + CONFIG.SYNC_MAX_VIDEOS + " video per permintaan"
    }, 413);
  }

  const accepted = [];
  let rejected = 0;
  const seen = new Set();

  for (const row of rows) {
    const video = normalizeVideo(row);

    if (!video || seen.has(video.id)) {
      rejected++;
      continue;
    }

    seen.add(video.id);
    accepted.push(video);
  }

  if (accepted.length === 0) {
    return privateJson({
      success: true,
      received: rows.length,
      upserted: 0,
      rejected,
      message: "Tidak ada data yang memenuhi syarat. D1 tidak diubah."
    });
  }

  let upserted = 0;

  try {
    for (let i = 0; i < accepted.length; i += CONFIG.SYNC_BATCH_SIZE) {
      const batch = accepted.slice(i, i + CONFIG.SYNC_BATCH_SIZE);

      const statements = batch.map(video =>
        env.DB.prepare(`
          INSERT INTO videos (
            id,
            title,
            thumbnail,
            duration,
            category,
            tags,
            embed_url,
            embedding_allowed,
            publication_allowed
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1)
          ON CONFLICT(id) DO UPDATE SET
            title = excluded.title,
            thumbnail = excluded.thumbnail,
            duration = excluded.duration,
            category = excluded.category,
            tags = excluded.tags,
            embed_url = excluded.embed_url,
            embedding_allowed = 1,
            publication_allowed = 1
          WHERE
            videos.title IS NOT excluded.title OR
            videos.thumbnail IS NOT excluded.thumbnail OR
            videos.duration IS NOT excluded.duration OR
            videos.category IS NOT excluded.category OR
            videos.tags IS NOT excluded.tags OR
            videos.embed_url IS NOT excluded.embed_url OR
            videos.embedding_allowed IS NOT 1 OR
            videos.publication_allowed IS NOT 1
        `).bind(
          video.id,
          video.title,
          video.thumbnail,
          video.duration,
          video.category,
          video.tags,
          video.embed_url
        )
      );

      await env.DB.batch(statements);
      upserted += batch.length;
    }

    const catalogCacheInvalidated = await invalidateCatalogCaches(env);

    return privateJson({
      success: true,
      received: rows.length,
      upserted,
      rejected,
      catalogCacheInvalidated,
      message: catalogCacheInvalidated
        ? "Sinkronisasi berhasil. Cache semua halaman katalog dan kategori diperbarui."
        : "Data berhasil disimpan ke D1, tetapi cache katalog belum dapat diperbarui karena KV tidak tersedia."
    });
  } catch (error) {
    return privateJson({
      success: false,
      message: "Gagal menyimpan data ke D1",
      error: error.message,
      processedBeforeError: upserted
    }, 500);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return json({ success: true });
    }

    if (url.pathname === "/sync") {
      if (request.method !== "POST") {
        return privateJson({
          success: false,
          message: "Gunakan POST untuk endpoint sinkronisasi"
        }, 405);
      }

      if (!env.DB) {
        return privateJson({
          success: false,
          message: "Binding D1 DB belum tersedia"
        }, 500);
      }

      return handleSync(request, env);
    }

    // Tes tulis-baca KV secara langsung untuk memisahkan masalah binding dari alur cache katalog.
    if (url.pathname === "/__kv-write-test") {
      if (!env.CACHE) {
        return privateJson({ success: false, binding: "CACHE", available: false }, 500);
      }
      const testKey = "dofiles:v1:/catalog:diagnostic-write-test";
      const testValue = JSON.stringify({
        test: true,
        timestamp: new Date().toISOString(),
        worker: "plain-butterfly-d717"
      });
      try {
        await env.CACHE.put(testKey, testValue, { expirationTtl: 300 });
        const readBack = await env.CACHE.get(testKey, "text");
        const listed = await env.CACHE.list({ prefix: "dofiles:v1:/catalog:diagnostic-write-test", limit: 10 });
        return privateJson({
          success: true,
          binding: "CACHE",
          writeCompleted: true,
          readBackMatches: readBack === testValue,
          readBack,
          listedKeys: listed.keys.map(item => item.name),
          listComplete: listed.list_complete === true
        });
      } catch (error) {
        return privateJson({
          success: false,
          binding: "CACHE",
          writeCompleted: false,
          error: error && error.message ? error.message : String(error)
        }, 500);
      }
    }

    // Endpoint pemeriksaan KV: hanya membaca daftar key katalog, tidak mengubah data.
    if (url.pathname === "/__kv-status") {
      if (!env.CACHE) {
        return privateJson({ success: false, binding: "CACHE", available: false }, 500);
      }
      try {
        const version = (await env.CACHE.get(CATALOG_VERSION_KEY, "text")) || "0";
        const listed = await env.CACHE.list({ prefix: "dofiles:v1:/catalog", limit: 50 });
        return privateJson({
          success: true,
          binding: "CACHE",
          available: true,
          catalogVersion: version,
          matchingKeyCount: listed.keys.length,
          keys: listed.keys.map(item => item.name),
          listComplete: !listed.list_complete ? false : true,
          cursor: listed.cursor || null
        });
      } catch (error) {
        return privateJson({
          success: false,
          binding: "CACHE",
          available: true,
          error: error && error.message ? error.message : String(error)
        }, 500);
      }
    }

    if (request.method !== "GET") {
      return json({
        success: false,
        message: "Method tidak diizinkan"
      }, 405);
    }

    if (!["/", "/catalog", "/latest", "/categories", "/video"].includes(url.pathname)) {
      return json({
        success: false,
        message: "Endpoint tidak ditemukan"
      }, 404);
    }

    // Cek cache SEBELUM menjalankan query D1.
    // TTL cache per endpoint untuk menekan pembacaan D1 saat trafik tinggi.
    // Detail video lebih lama karena cache detail juga dihangatkan dari katalog.
    const cacheTtl =
      url.pathname === "/video" ? 3600 :
      url.pathname === "/categories" || url.pathname === "/" ? 3600 :
      600;
    const cached = await getPublicCache(request, env, cacheTtl);
    if (cached) return cached;

    try {
      if (!env.DB) {
        return json({
          success: false,
          message: "Binding D1 DB belum tersedia"
        }, 500);
      }

      // DETAIL SATU VIDEO
      if (url.pathname === "/video") {
        const id = (url.searchParams.get("id") || "").trim();

        if (!/^[a-zA-Z0-9_-]+$/.test(id)) {
          return json({
            success: false,
            message: "ID video tidak valid"
          }, 400);
        }

        const video = await env.DB.prepare(`
          SELECT
            id,
            title,
            thumbnail,
            duration,
            category,
            tags,
            embed_url
          FROM videos
          WHERE id = ?
            AND ${VIDEO_FILTER}
          LIMIT 1
        `).bind(id).first();

        if (!video) {
          return json({
            success: false,
            message: "Video tidak ditemukan atau tidak tersedia"
          }, 404);
        }

        return storePublicCache(request, env, json({
          success: true,
          video: formatVideo(video)
        }), cacheTtl);
      }

      // DAFTAR KATEGORI
      if (url.pathname === "/categories" || url.pathname === "/") {
        const result = await env.DB.prepare(`
          SELECT DISTINCT category
          FROM videos
          WHERE ${VIDEO_FILTER}
          ORDER BY category
        `).all();

        return storePublicCache(request, env, json({
          success: true,
          categories: result.results.map(row => row.category)
        }), cacheTtl);
      }

      // KATALOG VIDEO
      const page = Math.max(
        1,
        Number(url.searchParams.get("page")) || 1
      );

      const limit = Math.min(
        CONFIG.MAX_PAGE_SIZE,
        Math.max(
          1,
          Number(url.searchParams.get("limit")) || CONFIG.PAGE_SIZE
        )
      );

      const keyword = (url.searchParams.get("q") || "").trim();
      const category = (url.searchParams.get("category") || "").trim();

      const isLatest = url.pathname === "/latest";
      const conditions = [VIDEO_FILTER];
      const bindings = [];

      if (keyword) {
        conditions.push("title LIKE ?");
        bindings.push("%" + keyword + "%");
      }

      if (category) {
        conditions.push("category = ?");
        bindings.push(category);
      }

      const where = conditions.join(" AND ");

      const countResult = await env.DB.prepare(`
        SELECT COUNT(*) AS total
        FROM videos
        WHERE ${where}
      `).bind(...bindings).first();

      const total = countResult.total || 0;
      const totalPages = Math.ceil(total / limit);
      const offset = (page - 1) * limit;

      const result = await env.DB.prepare(`
        SELECT
          id,
          title,
          thumbnail,
          duration,
          category,
          tags,
          embed_url
        FROM videos
        WHERE ${where}
        ORDER BY created_at DESC, rowid DESC
        LIMIT ? OFFSET ?
      `).bind(...bindings, limit, offset).all();

      // Hangatkan cache detail untuk semua video pada halaman katalog.
      // Klik video dari katalog tidak perlu membaca D1 lagi.
      await warmVideoDetailCache(request, env, result.results, 3600);

      return storePublicCache(request, env, json({
        success: true,
        total,
        page,
        limit,
        totalPages,
        videos: result.results.map(formatVideo)
      }), cacheTtl);

    } catch (error) {
      return json({
        success: false,
        message: "Kesalahan Worker",
        error: error.message
      }, 500);
    }
  },
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(runAutomaticWarm(env));
  }
};
