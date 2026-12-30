# Reading Journey

A local web app for reading papers the way you actually read them: start from one paper, follow its citations into the cited papers, keep notes under your highlights, and see the whole trail on a map.

![Hovering a citation shows the paper it points to, as in Zotero's reader](docs/citation-hover.png)

![Following a citation: the panel shows the citing sentence, the bibliography entry and the paper it points to](docs/citation-panel.png)

![The trace map: papers in the order reached, arrows labelled with the citation and its sentence, notes on each paper](docs/trace-map.png)

![Your own notes on the trace map, with labelled connections drawn to papers and between papers](docs/trace-map-notes.png)

## What it does

- **Reading sessions.** You start a session from a paper link (arXiv link or id, DOI, OpenReview, ACL Anthology, or any PDF address) or by uploading a PDF.
- **PDFs come from the web first.** The PDF is fetched from the paper's own site each time you open it and is not written to disk. A copy is kept only when you press **Save PDF**, or when the site needs a sign-in or doesn't serve a PDF, in which case the viewer asks you to upload the file (or try another link).
- **Notes live under highlights.** Select text, pick a color (or **Highlight + note**), and write notes under that highlight in the sidebar. Notes can be edited and deleted; deleting a highlight deletes its notes.
- **Citation previews on hover.** Rest the pointer on a citation such as `[13]`, `[3–5]` or `Peters et al., 2018a` and a small card shows the reference it points to: title, authors, venue and year, and the arXiv id or DOI when the lookup finds one, with the entry as printed underneath. A range shows every paper in it. Previews work from the PDF's citation links, and in PDFs without links from the text under the pointer (outside the reference list). Each entry is read and looked up once per paper, so moving between citations is quick, and clicking a citation still opens the citation panel below.
- **Citation hops.** Click a citation link in the PDF (for example `[13]` or `Vaswani et al., 2017`). A panel shows the sentence it is cited in, the bibliography entry it points to, and the cited paper found from arXiv ids or DOIs in the entry, the citing paper's reference list (Semantic Scholar), and title searches (Semantic Scholar, Crossref, OpenAlex, arXiv). **Open** records the hop and opens the cited paper in a new viewer tab. Its sidebar shows how the paper was cited in the previous one, with a button back to the exact citing passage.
  - If the lookup finds nothing, you can search by title, paste the cited paper's link, or record the hop and upload the PDF yourself.
  - For PDFs without citation links, select the marker or the reference text and choose **Follow citation**.
- **Trace map.** The **Trace map** toggle in the session header shows every paper in the session as a node (numbered in the order you reached them) and every hop as an arrow labelled with its marker and citation sentence. Nodes show your highlights and notes. Click a node for all of its notes, or an arrow for the full citation context, the reference, and buttons to jump to the citing passage or the cited paper.
- **Your own notes and connections on the map.** Add a free-standing note with **+ Note** (it goes beside the selected paper) or by double-clicking empty space, and write in it straight away. Drag a note to move it; it stays beside the nearest paper when the layout changes. Draw a connection by dragging from a dot on a card's edge to another card, papers and notes alike, or use **Connect to…** in the side panel. Click a connection to give it a label (such as "contradicts" or "same dataset"), reverse it or delete it. Notes take a colour, and the **Delete** key removes a selected note or connection; deleting a note deletes its connections. Everything is saved with the session.
- **Papers added by hand.** **+ Paper** on the trace map adds a paper from a link or an uploaded PDF without following a citation. Connect it to the other cards yourself, or open it from its side panel.
- **Mermaid export.** **Export Mermaid** on the trace map downloads the session as a `.mmd` [Mermaid](https://mermaid.js.org) flowchart: papers, the citations between them, highlight notes with the text they belong to, map notes, and your connections with their labels. Highlights without notes are left out.
- **In-paper navigation.** Internal links that aren't citations (sections, figures, equations) jump as usual, and **Back** returns to where you were.

## Run it

Requirements: [Node.js](https://nodejs.org) 22.18 or newer (the server runs TypeScript directly) and internet access.

```bash
npm install
npm run build
npm start
```

Then open http://127.0.0.1:5175. Sessions are stored in `./data` (set `RJA_DATA_DIR` to put them elsewhere, `PORT` to change the port).

For development with hot reload:

```bash
npm run dev    # app on http://localhost:5173, API on port 5175
```

## Tests

```bash
npm test                 # unit tests: identifiers, reference parsing, citation markers, citation lookup (mocked network), API, map notes and connections
npm run build && npm run test:e2e   # end-to-end in headless Chrome on real arXiv papers
```

The end-to-end test opens *Attention Is All You Need* from arXiv, hovers its `[1]` citation to check the preview, follows its `[1]` citation into *Layer Normalization*, highlights and annotates text, checks the trace map, returns to the citing passage, follows `[11]` by pasting the ResNet link, writes a note on the map and connects it to ResNet, saves and removes a PDF copy, and checks the upload fallback. It uses an installed Google Chrome; set `CHROME_PATH` to use another Chromium.

## How it works

- `server/` is a small Express server. It fetches PDFs from their source for rendering (with checks for sign-in pages, non-PDF responses and private network addresses), stores sessions as JSON files, saves or receives PDFs only when asked, and resolves citations through the public metadata services. Lookups send only reference text, titles and identifiers, with a generic User-Agent; responses are cached in `data/cache` for two weeks.
- `src/` is a React app using PDF.js for rendering. `src/pdf/citations.ts` reads the bibliography entry a citation link points to (handling one- and two-column bibliographies, raised anchors and entries that continue in the next column). `src/pdf/text.ts` finds the citation marker and the sentence around it, `src/pdf/markers.ts` recognises numbered, ranged and author–year citations under the pointer, and `shared/reference.ts` splits a bibliography entry into authors, title, venue and year for the hover preview.
- `shared/types.ts` describes sessions, papers, highlights, notes, hops, viewers, and the map notes and connections you add on the trace map.

## Known limits

- Citation clicks work best in PDFs made with LaTeX `hyperref`, which most arXiv papers are. Other PDFs use the **Follow citation** selection route.
- In PDFs without citation links, hover previews recognise bracketed numbers (`[12]`, `[3–5, 9]`) and author–year citations, but not superscript numbers.
- Paywalled papers can't be shown from the web; upload the PDF you have access to.
- Semantic Scholar's free API is rate-limited, so lookups can occasionally come back partial. The panel says which services it couldn't reach.

## Credits

Inspired by [Paper Trail](https://github.com/DE0CH/paper-trail) by Deyao Chen (MIT), which records branching reading trails inside one PDF. No code from it is included. Built on [PDF.js](https://mozilla.github.io/pdf.js/), [React Flow](https://reactflow.dev) and [dagre](https://github.com/dagrejs/dagre).

MIT License, see `LICENSE`.
