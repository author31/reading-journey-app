import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { setCacheDir, setFetch } from '../../server/http.ts';
import { guessTitle, resolveReference, titleCoverage } from '../../server/resolve.ts';

setCacheDir(null);

type Route = [RegExp, (url: string) => Response | Promise<Response>];
const calls: string[] = [];
function mockNetwork(routes: Route[]) {
  calls.length = 0;
  setFetch(async (url) => {
    calls.push(url);
    for (const [re, fn] of routes) if (re.test(url)) return fn(url);
    return new Response('blocked', { status: 503 });
  });
}
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
afterEach(() => setFetch((u, i) => fetch(u, i)));

test('guesses the title inside common reference styles', () => {
  assert.equal(guessTitle('[1] Jimmy Lei Ba, Jamie Ryan Kiros, and Geoffrey E Hinton. Layer normalization. arXiv preprint arXiv:1607.06450, 2016.'), 'Layer normalization');
  assert.equal(guessTitle('[13] Sepp Hochreiter and Jürgen Schmidhuber. Long short-term memory. Neural computation, 9(8):1735–1780, 1997.'), 'Long short-term memory');
  assert.equal(guessTitle('[21] A. Krizhevsky, I. Sutskever, and G. Hinton. Imagenet classification with deep convolutional neural networks. In NIPS, 2012.'), 'Imagenet classification with deep convolutional neural networks');
  assert.equal(guessTitle('Matthew Peters, Mark Neumann, Mohit Iyyer, Matt Gardner, Christopher Clark, Kenton Lee, and Luke Zettlemoyer. 2018a. Deep contextualized word representations. In NAACL.'), 'Deep contextualized word representations');
  assert.equal(guessTitle('Vaswani, A., Shazeer, N., Parmar, N. (2017). Attention is all you need. In Advances in Neural Information Processing Systems.'), 'Attention is all you need');
  assert.equal(guessTitle('[5] K. He, X. Zhang, S. Ren, and J. Sun, “Deep residual learning for image recognition,” in CVPR, 2016.'), 'Deep residual learning for image recognition');
});

test('scores how well a title matches a reference', () => {
  const ref = 'Sepp Hochreiter and Jürgen Schmidhuber. Long short- term memory. Neural computation, 1997.';
  assert.ok(titleCoverage('Long Short-Term Memory', ref) > 0.95);
  assert.ok(titleCoverage('Attention Is All You Need', ref) < 0.3);
});

test('an arXiv id in the reference resolves through arXiv', async () => {
  mockNetwork([
    [/export\.arxiv\.org\/api\/query\?id_list=1607\.06450/, () => new Response(`<feed><entry><id>http://arxiv.org/abs/1607.06450v1</id><published>2016-07-21T19:57:52Z</published><title>Layer Normalization</title><author><name>Jimmy Lei Ba</name></author><author><name>Jamie Ryan Kiros</name></author></entry></feed>`)],
  ]);
  const res = await resolveReference({ referenceText: 'Ba et al. Layer normalization. arXiv preprint arXiv:1607.06450, 2016.' });
  assert.equal(res.candidates.length, 1);
  assert.equal(res.candidates[0].title, 'Layer Normalization');
  assert.equal(res.candidates[0].pdfUrl, 'https://arxiv.org/pdf/1607.06450');
  assert.equal(res.candidates[0].via, 'arXiv id in the reference');
});

test('falls back to the arXiv abs page when the arXiv API is unreachable', async () => {
  mockNetwork([
    [/arxiv\.org\/abs\/1607\.06450/, () => new Response(`<meta name="citation_title" content="Layer Normalization" /><meta name="citation_author" content="Ba, Jimmy Lei" /><meta name="citation_date" content="2016/07/21" />`)],
  ]);
  const res = await resolveReference({ referenceText: 'arXiv:1607.06450' });
  assert.equal(res.candidates[0].title, 'Layer Normalization');
  assert.deepEqual(res.candidates[0].authors, ['Jimmy Lei Ba']);
  assert.ok(res.unavailable.includes('arXiv') === false, 'the abs page answered');
});

test('a DOI resolves through Crossref and picks up an open PDF', async () => {
  mockNetwork([
    [/api\.crossref\.org\/works\/10\.1038/, () => json({ message: { DOI: '10.1038/nature14539', title: ['Deep learning'], author: [{ given: 'Yann', family: 'LeCun' }], issued: { 'date-parts': [[2015]] }, 'container-title': ['Nature'] } })],
    [/api\.semanticscholar\.org\/graph\/v1\/paper\/DOI/, () => json({ title: 'Deep learning', externalIds: { DOI: '10.1038/nature14539' }, openAccessPdf: { url: 'https://example.org/deep-learning.pdf' } })],
  ]);
  const res = await resolveReference({ referenceText: 'Y. LeCun, Y. Bengio, G. Hinton. Deep learning. Nature 521, 2015. doi:10.1038/nature14539' });
  const c = res.candidates[0];
  assert.equal(c.title, 'Deep learning');
  assert.equal(c.venue, 'Nature');
  assert.equal(c.pdfUrl, 'https://example.org/deep-learning.pdf');
});

test('without ids, title searches are combined and ranked, with the cited paper on arXiv preferred', async () => {
  mockNetwork([
    [/semanticscholar\.org\/graph\/v1\/paper\/arXiv(:|%3A)1706\.03762\/references/, () =>
      json({ data: [{ citedPaper: { title: 'Long Short-Term Memory', year: 1997, authors: [{ name: 'S. Hochreiter' }], externalIds: { DOI: '10.1162/neco.1997.9.8.1735' } } }, { citedPaper: { title: 'Layer Normalization', year: 2016, externalIds: { ArXiv: '1607.06450' } } }] })],
    [/semanticscholar\.org\/graph\/v1\/paper\/search\/match/, () => json({ data: [{ title: 'Long Short-Term Memory', year: 1997, authors: [{ name: 'S. Hochreiter' }], externalIds: { DOI: '10.1162/neco.1997.9.8.1735' } }] })],
    [/api\.crossref\.org\/works\?/, () => json({ message: { items: [{ DOI: '10.1162/neco.1997.9.8.1735', title: ['Long Short-Term Memory'], issued: { 'date-parts': [[1997]] }, score: 90 }, { DOI: '10.1000/other', title: ['Something unrelated about memory'], score: 20 }] } })],
    [/api\.openalex\.org\/works\?/, () => new Response('down', { status: 500 })],
    [/semanticscholar\.org\/graph\/v1\/paper\/DOI/, () => json({ title: 'Long Short-Term Memory', externalIds: { DOI: '10.1162/neco.1997.9.8.1735' } })],
    [/api\.openalex\.org\/works\/doi/, () => json({ title: 'Long Short-Term Memory', doi: 'https://doi.org/10.1162/neco.1997.9.8.1735', best_oa_location: null })],
    [/export\.arxiv\.org\/api\/query\?search_query/, () => new Response('<feed></feed>')],
  ]);
  const res = await resolveReference({
    referenceText: '[13] Sepp Hochreiter and Jürgen Schmidhuber. Long short-term memory. Neural computation, 9(8):1735–1780, 1997.',
    source: { arxivId: '1706.03762' },
  });
  assert.equal(res.candidates[0].doi, '10.1162/neco.1997.9.8.1735');
  assert.ok(res.candidates[0].confidence > 0.9);
  assert.match(res.candidates[0].via, /reference list/);
  assert.ok(!res.candidates.some((c) => c.title.includes('unrelated')), 'weak matches are dropped');
  assert.deepEqual(res.unavailable, ['OpenAlex']);
  assert.ok(calls.every((u) => !/olivia|user|email/i.test(u)), 'requests carry nothing about the user');
});

test('reports every service it could not reach', async () => {
  mockNetwork([]);
  const res = await resolveReference({ referenceText: 'Some Author. A paper about things. In Conf, 2020.' });
  assert.equal(res.candidates.length, 0);
  assert.deepEqual(new Set(res.unavailable), new Set(['Semantic Scholar', 'Crossref', 'OpenAlex', 'arXiv']));
});
