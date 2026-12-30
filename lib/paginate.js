// Page maths shared by every paged list.
function paginate(total, requestedPage, perPage) {
  const pages = Math.max(1, Math.ceil(total / perPage));
  const n = parseInt(requestedPage, 10);
  const page = Math.min(Math.max(Number.isFinite(n) ? n : 1, 1), pages);
  const offset = (page - 1) * perPage;
  return {
    page,
    pages,
    perPage,
    total,
    offset,
    from: total === 0 ? 0 : offset + 1,
    to: Math.min(offset + perPage, total),
  };
}

// Page numbers to show: first, last, and a window around the current one,
// with null where numbers were skipped (rendered as "...").
function pageWindow(page, pages, span = 1) {
  const keep = new Set([1, pages]);
  for (let i = page - span; i <= page + span; i += 1) if (i >= 1 && i <= pages) keep.add(i);
  const sorted = [...keep].sort((a, b) => a - b);
  const out = [];
  sorted.forEach((n, i) => {
    if (i > 0 && n - sorted[i - 1] > 1) out.push(null);
    out.push(n);
  });
  return out;
}

// Builds a link generator: href(3) -> "/tickets?state=active&page=3".
function hrefBuilder(basePath, params = {}) {
  return (page) => {
    const q = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== '') q.set(k, v);
    });
    if (page > 1) q.set('page', String(page));
    const s = q.toString();
    return s ? `${basePath}?${s}` : basePath;
  };
}

module.exports = { paginate, pageWindow, hrefBuilder };
