import type { PageRect } from '../../shared/types';

/** The page's drawing box (inside its border), in viewport pixels. */
export function pageBox(pageDiv: HTMLElement) {
  const r = pageDiv.getBoundingClientRect();
  return { left: r.left + pageDiv.clientLeft, top: r.top + pageDiv.clientTop, width: pageDiv.clientWidth, height: pageDiv.clientHeight };
}

export function pageDivs(container: HTMLElement) {
  return [...container.querySelectorAll<HTMLElement>('.page[data-page-number]')];
}

export function pageAtPoint(container: HTMLElement, x: number, y: number) {
  for (const div of pageDivs(container)) {
    const b = pageBox(div);
    if (x >= b.left && x <= b.left + b.width && y >= b.top && y <= b.top + b.height) return { div, box: b, page: Number(div.dataset.pageNumber) };
  }
  return null;
}

export function toPageRect(r: DOMRect | { left: number; top: number; width: number; height: number }, box: ReturnType<typeof pageBox>, page: number): PageRect {
  return { page, x: (r.left - box.left) / box.width, y: (r.top - box.top) / box.height, w: r.width / box.width, h: r.height / box.height };
}

/** Client rectangles of the current selection, per page, merged into lines. */
export function selectionRects(container: HTMLElement, range: Range): PageRect[] {
  const out: PageRect[] = [];
  for (const r of range.getClientRects()) {
    if (r.width < 1.5 || r.height < 2) continue;
    const hit = pageAtPoint(container, r.left + r.width / 2, r.top + r.height / 2);
    if (!hit) continue;
    if (r.height > hit.box.height * 0.08) continue; // stray full-block rects from the text layer
    out.push(toPageRect(r, hit.box, hit.page));
  }
  return mergeLines(out);
}

export function mergeLines(rects: PageRect[]): PageRect[] {
  const sorted = [...rects].sort((a, b) => a.page - b.page || a.y - b.y || a.x - b.x);
  const merged: PageRect[] = [];
  for (const r of sorted) {
    const last = merged[merged.length - 1];
    if (last && last.page === r.page && Math.abs(last.y - r.y) < Math.min(last.h, r.h) * 0.5 && r.x <= last.x + last.w + 0.01) {
      const x1 = Math.min(last.x, r.x);
      const x2 = Math.max(last.x + last.w, r.x + r.w);
      const y1 = Math.min(last.y, r.y);
      const y2 = Math.max(last.y + last.h, r.y + r.h);
      Object.assign(last, { x: x1, y: y1, w: x2 - x1, h: y2 - y1 });
    } else merged.push({ ...r });
  }
  return merged;
}

export function unionRect(rects: PageRect[]) {
  const page = rects[0]?.page ?? 1;
  const same = rects.filter((r) => r.page === page);
  const x1 = Math.min(...same.map((r) => r.x));
  const y1 = Math.min(...same.map((r) => r.y));
  const x2 = Math.max(...same.map((r) => r.x + r.w));
  const y2 = Math.max(...same.map((r) => r.y + r.h));
  return { page, x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}
