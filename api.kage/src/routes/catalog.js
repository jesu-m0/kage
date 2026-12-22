// The channel catalog (IPTV + Acestream). Served auth-gated: only a known user
// can read it. The factory catalog lives in SQLite now (core/catalogStore.js);
// user-created channels (Phase 7) are merged in per request.
//
// The response is the url-free "public" shape (channels.publicOf): the frontend never needs raw
// stream urls (it plays via /stream/:id.m3u8), so origins stay server-side and each channel
// carries source_count / creator / health / visibility. Two user sections are prepended:
// "Mis canales" (the caller's own) and "De la familia" (others' public; an admin also sees
// others' private ones, so they can moderate).
//
// Thumbnails are DEDUPED: instead of an inline `thumbnail` on every channel (many share the same
// app-set photo or the same emoji tile), the response carries a `thumbs` dictionary — each distinct
// thumbnail once — and each channel references its key as `thumb`. A channel with no thumbnail just
// omits `thumb`. The frontend resolves `thumbs[item.thumb]` back to a thumbnail when rendering.

const express = require('express');

module.exports = function catalogRoutes({ guards, catalog, userChannels, channels }) {
  const router = express.Router();

  router.get('/catalog', guards.requireSession, (req, res) => {
    // Intern each distinct thumbnail to a small string key, building the dictionary as we go.
    const thumbs = {};
    const keyByThumb = new Map();
    let nextKey = 1;
    const internThumb = (t) => {
      if (!t) return undefined; // no thumbnail → no `thumb` key on the channel
      let k = keyByThumb.get(t);
      if (k === undefined) { k = String(nextKey++); keyByThumb.set(t, k); thumbs[k] = t; }
      return k;
    };
    // Public shape with its inline `thumbnail` replaced by a `thumb` dictionary key.
    const pack = (it) => {
      const { thumbnail, ...rest } = channels.publicOf(it);
      const thumb = internThumb(thumbnail);
      return thumb !== undefined ? { ...rest, thumb } : rest;
    };

    const data = catalog.get();
    const factory = data.categories.map((cat) => ({ name: cat.name, items: cat.items.map(pack) }));

    const { own, others } = userChannels.visibleTo(req.user.sub, req.user.role === 'admin');
    const userSections = [];
    if (own.length) userSections.push({ name: 'Mis canales', items: own.map(pack) });
    if (others.length) userSections.push({ name: 'De la familia', items: others.map(pack) });

    res.json({
      version: data.version,
      updated_at: data.updated_at,
      thumbs,
      categories: [...userSections, ...factory],
    });
  });

  return router;
};
