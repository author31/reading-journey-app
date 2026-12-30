// End-to-end test on real arXiv papers.
// Needs a built app (npm run build), internet access to arxiv.org, and Chromium:
//   CHROME_PATH=/path/to/chrome npm run test:e2e   (or install Chrome; it is found automatically)

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium, type Page } from 'playwright-core';

const root = path.resolve(import.meta.dirname, '..', '..');
const port = 5300 + Math.floor(Math.random() * 500);
const base = `http://127.0.0.1:${port}`;
const dataDir = await mkdtemp(path.join(os.tmpdir(), 'rja-e2e-'));

const server = spawn(process.execPath, ['server/index.ts'], {
  cwd: root,
  env: { ...process.env, PORT: String(port), RJA_DATA_DIR: dataDir, NODE_NO_WARNINGS: '1' },
  stdio: ['ignore', 'pipe', 'inherit'],
});
await new Promise<void>((res, rej) => {
  server.stdout!.on('data', (d) => String(d).includes('running at') && res());
  server.on('exit', (c) => rej(new Error(`server exited ${c}`)));
});

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || undefined,
  channel: process.env.CHROME_PATH ? undefined : 'chrome',
  args: ['--no-proxy-server', '--no-sandbox'],
  headless: true,
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors: string[] = [];
page.on('pageerror', (e) => errors.push(e.message));

let step = 0;
async function check(name: string, fn: () => Promise<void>) {
  step++;
  const t = Date.now();
  try {
    await fn();
    console.log(`ok ${step} - ${name} (${((Date.now() - t) / 1000).toFixed(1)}s)`);
  } catch (err) {
    console.log(`not ok ${step} - ${name}`);
    await page.screenshot({ path: path.join(dataDir, `fail-${step}.png`) }).catch(() => {});
    throw err;
  }
}

async function scrollToPage(p: Page, n: number) {
  await p.evaluate((n) => {
    const c = document.querySelector('.pdf-container')!;
    const el = document.querySelector<HTMLElement>(`.page[data-page-number="${n}"]`)!;
    c.scrollTop = el.offsetTop;
  }, n);
  await p.waitForSelector(`.page[data-page-number="${n}"] .textLayer span`, { timeout: 30000 });
  await p.waitForTimeout(600);
}

async function sessionJson() {
  const id = page.url().match(/#\/s\/([a-z0-9-]+)/)![1];
  return (await (await fetch(`${base}/api/sessions/${id}`)).json()) as import('../../shared/types.ts').Session;
}

try {
  await check('start a session from an arXiv link and render it from arxiv.org', async () => {
    await page.goto(base);
    await page.fill('input[name=source]', 'https://arxiv.org/abs/1706.03762');
    await page.click('button:has-text("Start reading")');
    await page.waitForSelector('.page[data-page-number="1"] canvas', { timeout: 90000 });
    await page.waitForSelector('.session-header h1:has-text("Attention Is All You Need")');
    const s = await sessionJson();
    const p = s.papers[s.rootPaperId];
    assert.equal(p.storage, 'remote');
    assert.equal(p.arxivId, '1706.03762');
    assert.ok(!existsSync(path.join(dataDir, 'pdfs', s.id)), 'nothing saved to disk before asking');
  });

  await check('hovering a citation shows the cited paper, and moving away hides it', async () => {
    await scrollToPage(page, 3);
    await page.hover('.page[data-page-number="3"] a[href="#cite.layernorm2016"]');
    await page.waitForSelector('[data-testid=cite-preview]', { timeout: 15000 });
    await page.waitForSelector('[data-testid=cite-preview] .cpv-foot:not(:has-text("Looking it up"))', { timeout: 30000 });
    const text = await page.innerText('[data-testid=cite-preview]');
    assert.match(text, /\[1\]/);
    assert.match(await page.innerText('[data-testid=cite-preview-title]'), /layer normalization/i);
    assert.match(text, /Ba/);
    assert.match(text, /arXiv:1607\.06450/);
    await page.mouse.move(5, 5);
    await page.waitForSelector('[data-testid=cite-preview]', { state: 'detached', timeout: 5000 });
  });

  await check('clicking a citation shows its context, reference and the resolved paper', async () => {
    await scrollToPage(page, 3);
    await page.click('.page[data-page-number="3"] a[href="#cite.layernorm2016"]');
    await page.waitForSelector('[data-testid=candidate]', { timeout: 30000 });
    const text = await page.innerText('[data-testid=citation-panel]');
    assert.match(text, /layer normalization \[1\]/i, 'context is the citing sentence');
    assert.match(text, /Layer normalization\. arXiv preprint arXiv:1607\.06450/i, 'reference entry read from the bibliography');
    assert.match(text, /arXiv 1607\.06450/);
  });

  await check('following the citation records a hop and opens a new viewer with the context', async () => {
    await page.click('[data-testid=candidate] button:has-text("Open")');
    await page.waitForSelector('[data-testid=hop-banner]');
    await page.waitForSelector('.page[data-page-number="1"] canvas', { timeout: 90000 });
    await page.waitForSelector('.session-header h1');
    assert.equal(await page.locator('[data-testid=sidebar] [data-testid=hop-banner]').count(), 1, 'the context is in the sidebar');
    await page.screenshot({ path: path.join(dataDir, 'hop-sidebar.png') });
    const banner = await page.innerText('[data-testid=hop-banner]');
    assert.match(banner, /Cited in Attention Is All You Need, page 3 as \[1\]/);
    assert.match(banner, /layer normalization \[1\]/i);
    assert.equal(await page.locator('[data-testid=viewer-tab]').count(), 2);
    const s = await sessionJson();
    assert.equal(s.hops.length, 1);
    assert.equal(s.papers[s.hops[0].toPaperId].arxivId, '1607.06450');
    assert.equal(s.papers[s.hops[0].toPaperId].title, 'Layer Normalization');
  });

  await check('highlight text in the cited paper and write a note under it', async () => {
    await page.waitForSelector('.page[data-page-number="1"] .textLayer span', { timeout: 30000 });
    // Select the first sentence-sized run of text on page 1 and release the mouse there.
    const pos = await page.evaluate(() => {
      const spans = [...document.querySelectorAll<HTMLElement>('.page[data-page-number="1"] .textLayer span')].filter((s) => (s.textContent ?? '').trim().length > 20);
      const span = spans[Math.min(6, spans.length - 1)];
      const range = document.createRange();
      range.selectNodeContents(span);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
      const r = span.getBoundingClientRect();
      return { x: r.right - 2, y: r.top + r.height / 2, text: span.textContent };
    });
    await page.mouse.move(pos.x, pos.y);
    await page.mouse.up();
    await page.waitForSelector('[data-testid=selection-menu]');
    await page.click('[data-testid=selection-menu] button:has-text("Highlight + note")');
    await page.waitForSelector('[data-testid=note-input]');
    await page.fill('[data-testid=note-input]', 'LayerNorm normalises over features, so it works with batch size 1.');
    await page.click('button:has-text("Add note")');
    await page.waitForSelector('[data-testid=note]:has-text("batch size 1")');
    await page.waitForSelector('.rja-hl');
    const s = await sessionJson();
    assert.equal(s.highlights.length, 1);
    assert.equal(s.highlights[0].notes.length, 1);
    assert.ok(s.highlights[0].text.length > 10);
  });

  await check('the trace map shows both papers, the hop with its context, and the note', async () => {
    await page.click('[data-testid=map-toggle]');
    await page.waitForSelector('[data-testid=trace-map]');
    await page.waitForSelector('[data-testid=map-node]');
    assert.equal(await page.locator('[data-testid=map-node]').count(), 2);
    assert.match(await page.innerText('[data-testid=trace-map]'), /batch size 1/);
    assert.match(await page.innerText('[data-testid=edge-label]'), /layer normalization \[1\]/i, 'the arrow shows the citation context');
    await page.click('[data-testid=edge-label]');
    await page.waitForSelector('[data-testid=map-panel]');
    assert.match(await page.innerText('[data-testid=map-panel]'), /layer normalization \[1\]/i);
    await page.screenshot({ path: path.join(dataDir, 'trace-map.png') });
  });

  await check('back to the citing passage returns to the first paper at page 3', async () => {
    await page.click('[data-testid=map-panel] button:has-text("Citing passage")');
    await page.waitForSelector('[data-testid=pdf-container]');
    await page.waitForSelector('.rja-flash', { timeout: 30000 });
    const active = await page.innerText('[data-testid=viewer-tab].active');
    assert.match(active, /Attention Is All You Need/);
    const flashPage = await page.$eval('.rja-flash', (el) => el.closest<HTMLElement>('.page')!.dataset.pageNumber);
    assert.equal(flashPage, '3');
  });

  await check('a citation the lookup cannot place can be opened by pasting its link', async () => {
    await scrollToPage(page, 3);
    // "residual connection [11]" cites ResNet, whose reference carries no arXiv id or DOI.
    const href = await page.$$eval('.page[data-page-number="3"] a[href^="#cite."]', (els) => els.map((e) => e.getAttribute('href')!).find((h) => /he20|resid|deep/i.test(h)) ?? els.map((e) => e.getAttribute('href')!).find((h) => !/layernorm/.test(h)));
    assert.ok(href, 'another citation link on page 3');
    await page.click(`.page[data-page-number="3"] a[href="${href}"]`);
    await page.waitForSelector('[data-testid=citation-panel]');
    await page.waitForFunction(() => !document.querySelector('[data-testid=citation-panel]')?.textContent?.includes('Looking up'), null, { timeout: 60000 });
    const text = await page.innerText('[data-testid=citation-panel]');
    assert.match(text, /\[\d+\]/, 'the bibliography entry was read');
    await page.fill('[data-testid=citation-panel] input[placeholder^="Or paste"]', 'https://arxiv.org/abs/1512.03385');
    await page.click('[data-testid=citation-panel] form:has(input[placeholder^="Or paste"]) button');
    await page.waitForSelector('[data-testid=hop-banner]');
    await page.waitForSelector('.page[data-page-number="1"] canvas', { timeout: 90000 });
    const s = await sessionJson();
    assert.equal(s.hops.length, 2);
    const resnet = s.papers[s.hops[1].toPaperId];
    assert.equal(resnet.arxivId, '1512.03385');
    assert.equal(resnet.title, 'Deep Residual Learning for Image Recognition');
    assert.match(s.hops[1].context, /residual connection \[\d+\]/);
    await page.click('[data-testid=map-toggle]');
    await page.waitForSelector('[data-testid=map-node]');
    assert.equal(await page.locator('[data-testid=map-node]').count(), 3);
    await page.screenshot({ path: path.join(dataDir, 'trace-map-3.png') });
    await page.click('[data-testid=map-toggle]');
    await page.click('[data-testid=viewer-tab] .tab-main >> nth=0');
    await page.waitForSelector('.page[data-page-number="1"] canvas', { timeout: 90000 });
  });

  await check('on the trace map, a note can be written, moved and connected, and both are saved', async () => {
    await page.click('[data-testid=map-toggle]');
    await page.waitForSelector('[data-testid=map-node]');
    const ln = page.locator('[data-testid=map-node]', { hasText: 'Layer Normalization' });
    const lnBox = (await ln.boundingBox())!;
    // Double-click empty space under a paper to add a note there, then write it.
    await page.mouse.dblclick(lnBox.x + lnBox.width / 2, lnBox.y + lnBox.height + 110);
    await page.waitForSelector('[data-testid=map-sticky-editor]');
    await page.waitForTimeout(150);
    await page.keyboard.type('Pre-LN or post-LN?');
    await page.keyboard.press('Control+Enter');
    await page.waitForFunction(() => document.querySelector('[data-testid=map-sticky]')?.textContent?.includes('Pre-LN or post-LN?'));
    await page.click('[data-testid=map-panel] .close');
    // Drag from the note's edge dot onto the ResNet card to connect them, then label it.
    const sticky = page.locator('[data-testid=map-sticky]');
    await sticky.hover();
    const dot = (await sticky.locator('.react-flow__handle-top').boundingBox())!;
    const res = (await page.locator('[data-testid=map-node]', { hasText: 'Deep Residual Learning' }).boundingBox())!;
    await page.mouse.move(dot.x + dot.width / 2, dot.y + dot.height / 2);
    await page.mouse.down();
    await page.mouse.move(dot.x + 30, dot.y - 40, { steps: 6 });
    await page.mouse.move(res.x + res.width * 0.3, res.y + res.height / 2, { steps: 12 });
    await page.mouse.up();
    await page.waitForSelector('[data-testid=link-label-input]');
    await page.fill('[data-testid=link-label-input]', 'used together');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-testid=link-label]:has-text("used together")');
    // Move the note; it stays beside the paper it was dropped next to.
    const before = (await sticky.boundingBox())!;
    await page.mouse.move(before.x + 30, before.y + 12);
    await page.mouse.down();
    await page.mouse.move(before.x + 110, before.y + 52, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(500);
    let s = await sessionJson();
    assert.equal(s.mapNotes?.length, 1);
    const note = s.mapNotes![0];
    assert.equal(note.text, 'Pre-LN or post-LN?');
    assert.ok(note.anchorPaperId && s.papers[note.anchorPaperId], 'the note is placed relative to a paper');
    assert.equal(s.mapLinks?.length, 1);
    assert.deepEqual(s.mapLinks![0].from, { kind: 'note', id: note.id });
    assert.equal(s.mapLinks![0].to.kind, 'paper');
    assert.equal(s.papers[s.mapLinks![0].to.id].arxivId, '1512.03385');
    assert.equal(s.mapLinks![0].label, 'used together');
    await page.screenshot({ path: path.join(dataDir, 'trace-map-notes.png') });
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('[data-testid=export-mermaid]')]);
    assert.equal(download.suggestedFilename(), 'Attention-Is-All-You-Need.mmd');
    const mmdFile = path.join(dataDir, 'export.mmd');
    await download.saveAs(mmdFile);
    const mmd = await readFile(mmdFile, 'utf8');
    for (const re of [/p1\["\(1\) Attention Is All You Need/, /p1 -->\|"\[1\], p\. 3/, /✎ LayerNorm normalises over features/, /n1\("Pre-LN or post-LN\?"\)/, /n1 ==>\|"used together"\| p3/]) assert.match(mmd, re);
    // After a reload both are still on the map; deleting the note removes its connection too.
    await page.reload();
    await page.waitForSelector('[data-testid=map-sticky]');
    assert.equal(await page.locator('.react-flow__edge-link').count(), 1);
    await page.locator('[data-testid=map-sticky]').click();
    await page.click('[data-testid=delete-map-note]');
    await page.waitForFunction(() => !document.querySelector('[data-testid=map-sticky]') && !document.querySelector('.react-flow__edge-link'));
    s = await sessionJson();
    assert.equal(s.mapNotes?.length, 0);
    assert.equal(s.mapLinks?.length, 0);
    assert.equal(s.hops.length, 2, 'citation hops are untouched');
    await page.click('[data-testid=map-toggle]');
    await page.click('[data-testid=viewer-tab] .tab-main >> nth=0');
    await page.waitForSelector('.page[data-page-number="1"] canvas', { timeout: 90000 });
  });

  await check('zoom is kept when switching tabs, and Fit goes back to the page width', async () => {
    const width = () => page.$eval('.page[data-page-number="1"]', (el) => el.clientWidth);
    const tab = async (n: number) => {
      await page.click(`[data-testid=viewer-tab] .tab-main >> nth=${n}`);
      await page.waitForSelector('.page[data-page-number="1"]', { timeout: 90000 });
      await page.waitForTimeout(500);
    };
    const fit = await width();
    await page.click('button[aria-label="Zoom out"]');
    await page.click('button[aria-label="Zoom out"]');
    const zoomed = await width();
    assert.ok(zoomed < fit * 0.85, `${zoomed} is smaller than ${fit}`);
    await tab(1);
    assert.ok(Math.abs((await width()) - zoomed) > 20, 'the other tab keeps its own zoom');
    await tab(0);
    assert.ok(Math.abs((await width()) - zoomed) <= 1, 'zoom survived the switch');
    await page.click('button:has-text("Fit")');
    assert.ok(Math.abs((await width()) - fit) <= 1);
  });

  await check('a highlight started on the right half of a letter includes that letter', async () => {
    await scrollToPage(page, 2);
    const at = await page.evaluate(() => {
      const span = [...document.querySelectorAll<HTMLElement>('.page[data-page-number="2"] .textLayer span')].find((s) => s.textContent?.startsWith('Recurrent neural'))!;
      const r = document.createRange();
      r.setStart(span.firstChild!, 0);
      r.setEnd(span.firstChild!, 1);
      const b = r.getBoundingClientRect();
      return { left: b.left, x: b.left + b.width * 0.8, y: b.top + b.height / 2 };
    });
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.mouse.move(at.x + 200, at.y, { steps: 8 });
    await page.mouse.up();
    await page.click('[data-testid=selection-menu] .swatch >> nth=0');
    await page.waitForSelector('.page[data-page-number="2"] .rja-hl');
    const h = (await sessionJson()).highlights.at(-1)!;
    assert.match(h.text, /^Recurrent/);
    const left = await page.$eval('.page[data-page-number="2"] .rja-hl', (el) => el.getBoundingClientRect().left);
    assert.ok(Math.abs(left - at.left) < 1.5, 'the first letter is covered');
  });

  await check('a paper can be added on the trace map by hand, and the map keeps its zoom', async () => {
    await page.click('[data-testid=map-toggle]');
    await page.waitForSelector('[data-testid=map-node]');
    await page.click('[data-testid=add-map-paper]');
    await page.fill('[data-testid=add-paper-form] input[name=paper-source]', '1409.0473');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-testid=add-paper-form]', { state: 'detached', timeout: 60000 });
    await page.waitForFunction(() => document.querySelectorAll('[data-testid=map-node]').length === 4);
    await page.waitForSelector('[data-testid=map-panel]');
    await page.waitForTimeout(500);
    const s = await sessionJson();
    assert.ok(Object.values(s.papers).some((p) => p.arxivId === '1409.0473'));
    assert.equal(s.hops.length, 2, 'no hop is recorded');
    await page.screenshot({ path: path.join(dataDir, 'trace-map-added.png') });
    await page.click('[data-testid=map-panel] .close');
    await page.click('.react-flow__controls-zoomout');
    await page.waitForTimeout(500);
    const transform = () => page.$eval('.react-flow__viewport', (el) => (el as HTMLElement).style.transform);
    const before = await transform();
    await page.click('[data-testid=viewer-tab] .tab-main >> nth=0');
    await page.waitForSelector('.page[data-page-number="1"]', { timeout: 90000 });
    await page.click('[data-testid=map-toggle]');
    await page.waitForSelector('[data-testid=map-node]');
    await page.waitForTimeout(500);
    assert.equal(await transform(), before);
    await page.click('[data-testid=viewer-tab] .tab-main >> nth=0');
    await page.waitForSelector('.page[data-page-number="1"]', { timeout: 90000 });
    await page.waitForSelector('button:has-text("Save PDF"):enabled', { timeout: 90000 });
  });

  await check('Save PDF keeps a copy on disk only when asked, and it can be removed', async () => {
    await page.click('button:has-text("Save PDF")');
    await page.waitForSelector('button:has-text("Saved · remove copy")', { timeout: 60000 });
    const s = await sessionJson();
    const file = path.join(dataDir, 'pdfs', s.id, `${s.rootPaperId}.pdf`);
    assert.ok(existsSync(file));
    assert.equal((await readFile(file)).subarray(0, 5).toString(), '%PDF-');
    await page.click('button:has-text("Saved · remove copy")');
    await page.waitForSelector('button:has-text("Save PDF")', { timeout: 60000 });
    assert.ok(!existsSync(file));
  });

  await check('a source that is not a PDF asks for an upload, and the upload renders', async () => {
    // Keep a real PDF to upload: download one through the app's own route.
    const s = await sessionJson();
    const pdfBytes = Buffer.from(await (await fetch(`${base}/api/sessions/${s.id}/papers/${s.rootPaperId}/pdf`)).arrayBuffer());
    const tmpPdf = path.join(dataDir, 'upload-me.pdf');
    await (await import('node:fs/promises')).writeFile(tmpPdf, pdfBytes);
    await page.goto(base);
    await page.fill('input[name=source]', 'https://arxiv.org/');
    await page.fill('input[name=title]', 'Upload fallback');
    await page.click('button:has-text("Start reading")');
    await page.waitForSelector('[data-testid=upload-prompt]', { timeout: 60000 });
    assert.match(await page.innerText('[data-testid=upload-prompt]'), /web page instead of a PDF/);
    await page.setInputFiles('[data-testid=upload-input]', tmpPdf);
    await page.waitForSelector('.page[data-page-number="1"] canvas', { timeout: 60000 });
    const s2 = await sessionJson();
    assert.equal(s2.papers[s2.rootPaperId].storage, 'uploaded');
  });

  assert.deepEqual(errors, [], 'no errors in the page');
  console.log(`\nAll ${step} end-to-end checks passed. Screenshots and data: ${dataDir}`);
} finally {
  await browser.close();
  server.kill();
  if (process.env.KEEP_E2E_DATA !== '1' && process.exitCode === undefined) await rm(dataDir, { recursive: true, force: true }).catch(() => {});
}
