const { getB2Accounts, authorizeB2 } = require("./_b2");

/**
 * Streams/redirects any file from Hugging Face (when HF_TOKEN is set)
 * or falls back to Backblaze B2.
 * Query params: ?file=<path>&account=<optional_b2_account_id>
 */
module.exports = async function handler(req, res) {
  const file = req.query.file;
  if (!file || typeof file !== "string") {
    return res.status(400).json({ error: "Missing ?file=" });
  }

  const hfToken = process.env.HF_TOKEN;
  const hfDataset = process.env.HF_DATASET || "Slycut/slycut-videos";

  if (hfToken) {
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
  }

  // Fallback to Backblaze B2
  const accounts = getB2Accounts();
  if (accounts.length === 0) {
    return res.status(500).json({ error: "Storage keys not configured" });
  }

  const requestedId = typeof req.query.account === "string" ? req.query.account : accounts[0].id;
  const account = accounts.find((a) => a.id === requestedId) || accounts[0];

  try {
    const auth = await authorizeB2(account);
    const dlRes = await fetch(`${auth.apiUrl}/b2api/v2/b2_get_download_authorization`, {
      method: "POST",
      headers: {
        Authorization: auth.authorizationToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        bucketId: auth.allowed.bucketId,
        fileNamePrefix: file,
        validDurationInSeconds: 3600,
      }),
    });

    if (!dlRes.ok) {
      return res.status(502).json({ error: "B2 download auth failed" });
    }

    const dlAuth = await dlRes.json();
    const encodedPath = file.split("/").map(encodeURIComponent).join("/");
    const signedUrl = `${auth.downloadUrl}/file/${account.bucket}/${encodedPath}?Authorization=${dlAuth.authorizationToken}`;
    return res.redirect(302, signedUrl);
  } catch (err) {
    return res.status(502).json({ error: err.message || "B2 error" });
  }
};
