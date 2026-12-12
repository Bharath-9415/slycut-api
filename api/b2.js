/**
 * Redirects/streams any file from the private Hugging Face dataset (Slycut/slycut-videos).
 * Query param: ?file=<path_in_dataset>
 */
module.exports = async function handler(req, res) {
  const file = req.query.file;
  if (!file || typeof file !== "string") {
    return res.status(400).json({ error: "Missing ?file=" });
  }

  const hfToken = process.env.HF_TOKEN;
  const hfDataset = process.env.HF_DATASET || "Slycut/slycut-videos";
  if (!hfToken) {
    return res.status(500).json({ error: "HF_TOKEN not configured" });
  }

  try {
    const encodedPath = file.split("/").map(encodeURIComponent).join("/");
    const hfUrl = `https://huggingface.co/datasets/${hfDataset}/resolve/main/${encodedPath}`;
    const hfRes = await fetch(hfUrl, {
      headers: { Authorization: `Bearer ${hfToken}` },
      redirect: "manual",
    });

    const location = hfRes.headers.get("location");
    if (hfRes.status >= 300 && hfRes.status < 400 && location) {
      return res.redirect(302, location);
    }

    if (hfRes.ok) {
      const contentType = hfRes.headers.get("content-type") || "application/octet-stream";
      const buf = Buffer.from(await hfRes.arrayBuffer());
      res.setHeader("Content-Type", contentType);
      res.setHeader("Cache-Control", "public, max-age=3600");
      return res.status(200).send(buf);
    }

    return res.status(hfRes.status).json({ error: `HF fetch failed (${hfRes.status})` });
  } catch (err) {
    return res.status(502).json({ error: err.message || "HF error" });
  }
};
