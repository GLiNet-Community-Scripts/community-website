// Brings the figures in the text of an advisory up to date in the reader's browser. The page
// is built once a day; the report service works the figures out every quarter of an hour.
// The element with data-figures names the worker's live.json, says as of when the figures
// on the page are, and carries what an answer is checked against. Every figure in the text
// stands in a span with data-fig, its placeholder. The answer is checked as at build
// (lib/figures.ts), and only if it passes and is newer than what the page shows are the
// spans set again, all of them, as text. The charts and their notes stay as the build drew
// them. Without an answer, or with one that fails anything, the page stays as it is.
import { judge, parseGuard, show } from '../lib/figures';
import { liveJson } from './live-json';

for (const box of document.querySelectorAll<HTMLElement>('[data-figures]')) {
  let data: { src?: unknown; shown?: unknown; guard?: unknown };
  try {
    data = JSON.parse(box.dataset.figures || '') ?? {};
  } catch {
    continue;
  }
  const { src, shown } = data, g = parseGuard(data.guard);
  if (typeof src !== 'string' || typeof shown !== 'string' || Number.isNaN(Date.parse(shown)) || !g) continue;
  const spans = [...box.querySelectorAll<HTMLElement>('[data-fig]')];
  const refs = spans.map((s) => s.dataset.fig || '');
  liveJson(src).then((j) => {
    const v = judge(j, g, refs, Date.now());
    if (!v.ok || Date.parse(v.figures.as_of) <= Date.parse(shown)) return;
    const texts = refs.map((r) => show(v.values, r));
    spans.forEach((s, i) => (s.textContent = texts[i]));
  });
}
