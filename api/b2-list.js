const { getB2Accounts, authorizeB2 } = require("./_b2");

/**
 * Lists all series folders and .mp4 episodes across all configured B2 accounts.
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

      for (const [id, epFiles] of Object.entries(seriesMap)) {
        epFiles.sort();
        allSeries.push({
          seriesId: id,
          title: `Drama ${id}`,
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
