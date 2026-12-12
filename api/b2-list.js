const { getB2Accounts, authorizeB2 } = require("./_b2");

const METADATA_BASE = "https://dramabox-rest-api-node-roan.vercel.app/api/home";

async function fetchDramaMetadataMap() {
  const map = {};
  try {
    const pages = [1, 2];
    const responses = await Promise.allSettled(
      pages.map((p) => fetch(`${METADATA_BASE}?page=${p}&size=100&lang=en`))
    );
    for (const res of responses) {
      if (res.status !== "fulfilled" || !res.value.ok) continue;
      const json = await res.value.json();
      const items = Array.isArray(json.data) ? json.data : [];
      for (const item of items) {
        if (!item || !item.id) continue;
        const id = String(item.id);
        const tags = Array.isArray(item.tags)
          ? item.tags.map((t) => t.tagEnName || t.tagName).filter(Boolean)
          : [];
        map[id] = {
          title: item.name || "",
          cover: item.cover || "",
          description: item.introduction || "",
          categories: tags.slice(0, 3),
        };
      }
    }
  } catch {
    // Metadata lookup is best-effort; fallback to folder ID
  }
  return map;
}

/**
 * Lists all series folders and .mp4 episodes across all configured B2 accounts,
 * enriching numeric DramaBox IDs with real titles, covers, and categories.
 */
module.exports = async function handler(req, res) {
  const accounts = getB2Accounts();
  if (accounts.length === 0) {
    return res.status(500).json({ error: "B2 keys not configured" });
  }

  const proto = req.headers["x-forwarded-proto"] || "https";
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  const baseUrl = `${proto}://${host}`;

  try {
    const metaPromise = fetchDramaMetadataMap();
    const allSeries = [];

    for (const account of accounts) {
      const auth = await authorizeB2(account);
      const listRes = await fetch(`${auth.apiUrl}/b2api/v2/b2_list_file_names`, {
        method: "POST",
        headers: {
          Authorization: auth.authorizationToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          bucketId: auth.allowed.bucketId,
          maxFileCount: 1000,
        }),
      });

      if (!listRes.ok) continue;
      const { files = [] } = await listRes.json();

      const seriesMap = {};
      for (const f of files) {
        const name = f.fileName || "";
        if (!name.endsWith(".mp4")) continue;
        const parts = name.split("/");
        const seriesId = parts.length > 1 ? parts[0] : "default";
        if (!seriesMap[seriesId]) seriesMap[seriesId] = [];
        seriesMap[seriesId].push(name);
      }

      const metaMap = await metaPromise;
      for (const [id, epFiles] of Object.entries(seriesMap)) {
        epFiles.sort();
        const meta = metaMap[id] || {};
        allSeries.push({
          seriesId: id,
          title: meta.title || `Drama ${id}`,
          cover: meta.cover || "",
          description: meta.description || "",
          categories: meta.categories || [],
          episodes: epFiles.map((fileName, idx) => ({
            episodeNumber: idx + 1,
            videoUrl: `${baseUrl}/api/b2?account=${encodeURIComponent(account.id)}&file=${encodeURIComponent(fileName)}`,
          })),
        });
      }
    }

    return res.status(200).json({ series: allSeries });
  } catch (err) {
    return res.status(502).json({ error: err.message || "Failed to list B2 files" });
  }
};
