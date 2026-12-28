import assert from 'node:assert/strict';
import { test } from 'node:test';
import { arxivFromDoi, findArxivId, findDoi } from '../../server/ids.ts';
import { parseSource } from '../../server/sources.ts';

test('finds arXiv ids in reference strings', () => {
  assert.equal(findArxivId('Layer normalization. arXiv preprint arXiv:1607.06450, 2016.'), '1607.06450');
  assert.equal(findArxivId('CoRR, abs/1409.0473, 2014'), '1409.0473');
  assert.equal(findArxivId('https://arxiv.org/abs/2010.11929v2'), '2010.11929');
  assert.equal(findArxivId('arXiv: 1706. 03762'), '1706.03762');
  assert.equal(findArxivId('arXiv e-prints, art. arXiv:2303.08774'), '2303.08774');
  assert.equal(findArxivId('Preprint hep-th/9901001 on arXiv'), 'hep-th/9901001');
  assert.equal(findArxivId('Nature 521, 436–444 (2015).'), undefined);
  assert.equal(findArxivId('arXiv 1234.5678'), undefined, 'month 34 is not valid');
});

test('finds DOIs and trims punctuation', () => {
  assert.equal(findDoi('Neural computation, 9(8):1735–1780, 1997. doi:10.1162/neco.1997.9.8.1735.'), '10.1162/neco.1997.9.8.1735');
  assert.equal(findDoi('https://doi.org/10.1038/nature14539)'), '10.1038/nature14539');
  assert.equal(findDoi('no identifier here'), undefined);
  assert.equal(arxivFromDoi('10.48550/arXiv.1706.03762'), '1706.03762');
});

test('parses paper links into a PDF to render', () => {
  assert.deepEqual(parseSource('https://arxiv.org/abs/1706.03762'), { kind: 'arxiv', arxivId: '1706.03762', pdfUrl: 'https://arxiv.org/pdf/1706.03762', landingUrl: 'https://arxiv.org/abs/1706.03762' });
  assert.equal(parseSource('arXiv:1706.03762v5')?.arxivId, '1706.03762');
  assert.equal(parseSource('https://arxiv.org/pdf/1607.06450v1')?.pdfUrl, 'https://arxiv.org/pdf/1607.06450');
  assert.equal(parseSource('https://openreview.net/forum?id=YicbFdNTTy')?.pdfUrl, 'https://openreview.net/pdf?id=YicbFdNTTy');
  assert.equal(parseSource('https://aclanthology.org/N19-1423/')?.pdfUrl, 'https://aclanthology.org/N19-1423.pdf');
  assert.equal(parseSource('10.1038/nature14539')?.kind, 'doi');
  assert.equal(parseSource('https://doi.org/10.48550/arXiv.1810.04805')?.arxivId, '1810.04805');
  assert.equal(parseSource('https://example.org/paper.pdf')?.kind, 'pdf');
  assert.equal(parseSource('not a link at all'), undefined);
});
