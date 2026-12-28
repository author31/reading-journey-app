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
