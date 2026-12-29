import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseReference, shortAuthors } from '../../shared/reference.ts';
import { authorYearMarker } from '../../src/pdf/text.ts';
import { authorYearAt, destFromHref, expandNumbers, linkedNumbers, numberGroupAt, numbersLabel } from '../../src/pdf/markers.ts';

test('reads the destination back from a PDF.js link', () => {
  assert.equal(destFromHref('#cite.vaswani2017attention'), 'cite.vaswani2017attention');
  assert.equal(destFromHref(`#${escape('cite.Müller:2020')}`), 'cite.Müller:2020');
  assert.deepEqual(destFromHref(`#${escape(JSON.stringify([{ num: 12, gen: 0 }, { name: 'XYZ' }, 72, 700, null]))}`), [{ num: 12, gen: 0 }, { name: 'XYZ' }, 72, 700, null]);
  assert.equal(destFromHref(''), null);
  assert.equal(destFromHref('https://example.org'), null);
  assert.equal(destFromHref('#%5Bnot json'), null);
});

test('expands numeric citation groups and ranges', () => {
  assert.deepEqual(expandNumbers('12'), [12]);
  assert.deepEqual(expandNumbers('2, 7'), [2, 7]);
  assert.deepEqual(expandNumbers('3–5, 9'), [3, 4, 5, 9]);
  assert.deepEqual(expandNumbers('3-5;8'), [3, 4, 5, 8]);
  assert.equal(expandNumbers('0, 1'), null); // an interval
  assert.equal(expandNumbers('a, b'), null);
  assert.equal(expandNumbers('5–3'), null);
  assert.equal(numbersLabel([3, 4, 5]), '[3–5]');
  assert.equal(numbersLabel([2, 7]), '[2, 7]');
  assert.equal(numbersLabel([12]), '[12]');
});

test('finds the numeric citation under the pointer', () => {
  const text = 'as shown before [3–5, 9] and in [12]. The interval [0, 1] is not one.';
  const g = numberGroupAt(text, text.indexOf('9'));
  assert.deepEqual(g && { text: g.text, numbers: g.numbers, hovered: g.hovered }, { text: '[3–5, 9]', numbers: [3, 4, 5, 9], hovered: [9] });
  assert.deepEqual(numberGroupAt(text, text.indexOf('–'))?.hovered, [3, 4, 5]); // on a range: the whole range
  assert.deepEqual(numberGroupAt(text, text.indexOf('[3'))?.hovered, [3, 4, 5, 9]); // on the bracket: the whole group
  assert.deepEqual(numberGroupAt(text, text.indexOf('12') + 1)?.hovered, [12]);
  assert.deepEqual(numberGroupAt(text, text.indexOf(', 9') + 1)?.hovered, [3, 4, 5, 9]); // on the space after a comma
  assert.equal(numberGroupAt(text, text.indexOf('[0') + 1), null);
  assert.equal(numberGroupAt(text, text.indexOf('shown')), null);
});

test('a linked range end stands for the whole range', () => {
  const text = 'recurrent models [3–5] and attention [7, 9].';
  const at3 = text.indexOf('3');
  const at5 = text.indexOf('5');
  assert.deepEqual(linkedNumbers(text, at3, at3 + 1, 3), [3, 4, 5]);
  assert.deepEqual(linkedNumbers(text, at5, at5 + 1, 5), [3, 4, 5]);
  const at9 = text.indexOf('9');
  assert.deepEqual(linkedNumbers(text, at9, at9 + 1, 9), [9]);
  assert.deepEqual(linkedNumbers(text, -1, -1, 9), [9]);
  const ieee = 'as in [3]–[5], and [8].';
  assert.deepEqual(linkedNumbers(ieee, ieee.indexOf('[5]'), ieee.indexOf('[5]') + 3, 5), [3, 4, 5]);
  assert.deepEqual(linkedNumbers(ieee, ieee.indexOf('[8]'), ieee.indexOf('[8]') + 3, 8), [8]);
});

test('finds author–year citations under the pointer', () => {
  const text = 'ELMo (Peters et al., 2018a) and layer norm, as in Ba and Hinton (2016), help. In 2017 we did more.';
  assert.equal(authorYearAt(text, text.indexOf('Peters') + 2)?.marker, 'Peters et al., 2018a');
  assert.equal(authorYearAt(text, text.indexOf('2016'))?.marker, 'Ba and Hinton (2016)');
  assert.equal(authorYearAt(text, text.indexOf('2017')), null);
  assert.equal(authorYearAt(text, text.indexOf('help')), null);
});

test('splits bibliography entries into authors, title, venue and year', () => {
  const ba = parseReference('[1] Jimmy Lei Ba, Jamie Ryan Kiros, and Geoffrey E Hinton. Layer normalization. arXiv preprint arXiv:1607.06450, 2016.');
  assert.deepEqual(
    { label: ba.label, authors: ba.authors, title: ba.title, venue: ba.venue, year: ba.year, arxivId: ba.arxivId },
    { label: '1', authors: ['Jimmy Lei Ba', 'Jamie Ryan Kiros', 'Geoffrey E Hinton'], title: 'Layer normalization', venue: 'arXiv preprint', year: '2016', arxivId: '1607.06450' },
  );
  const he = parseReference('[5] K. He, X. Zhang, S. Ren, and J. Sun, “Deep residual learning for image recognition,” in CVPR, 2016.');
  assert.deepEqual([he.authors, he.title, he.venue, he.year], [['K. He', 'X. Zhang', 'S. Ren', 'J. Sun'], 'Deep residual learning for image recognition', 'CVPR', '2016']);
  const apa = parseReference('Vaswani, A., Shazeer, N., Parmar, N. (2017). Attention is all you need. In Advances in Neural Information Processing Systems.');
  assert.deepEqual([apa.authors, apa.year, apa.venue], [['A. Vaswani', 'N. Shazeer', 'N. Parmar'], '2017', 'Advances in Neural Information Processing Systems']);
  const peters = parseReference('Matthew Peters, Mark Neumann, Mohit Iyyer, Matt Gardner, Christopher Clark, Kenton Lee, and Luke Zettlemoyer. 2018a. Deep contextualized word representations. In NAACL.');
  assert.deepEqual([peters.title, peters.year, peters.venue], ['Deep contextualized word representations', '2018', 'NAACL']);
  assert.equal(shortAuthors(peters.authors), 'Matthew Peters, Mark Neumann, Mohit Iyyer et al.');
  const vit = parseReference('Alexey Dosovitskiy, Lucas Beyer, et al. An image is worth 16x16 words. arXiv preprint arXiv:2010.11929, 2020.');
  assert.deepEqual([vit.authors, vit.etAl, vit.title, vit.year], [['Alexey Dosovitskiy', 'Lucas Beyer'], true, 'An image is worth 16x16 words', '2020']); // 2010 in the id is not the year
  const kaiser = parseReference('[16] Łukasz Kaiser and Samy Bengio. Can active memory replace attention? In Advances in Neural Information Processing Systems, (NIPS), 2016.');
  assert.deepEqual([kaiser.title, kaiser.venue], ['Can active memory replace attention', 'Advances in Neural Information Processing Systems, (NIPS)']);
  const memnet = parseReference('[34] Sainbayar Sukhbaatar, Arthur Szlam, Jason Weston, and Rob Fergus. End-to-end memory networks. In C. Cortes, N. D. Lawrence, D. D. Lee, M. Sugiyama, and R. Garnett, editors, Advances in Neural Information Processing Systems 28, pages 2440–2448. Curran Associates, Inc., 2015.');
  assert.deepEqual([memnet.title, memnet.venue, memnet.year], ['End-to-end memory networks', 'Advances in Neural Information Processing Systems 28', '2015']);
  assert.equal(parseReference('[12] S. Hochreiter, Y. Bengio. Gradient flow in recurrent nets: the difficulty of learning long-term dependencies, 2001.').title, 'Gradient flow in recurrent nets: the difficulty of learning long-term dependencies');
  assert.equal(parseReference('2014. 3, 5').label, undefined); // the tail of an entry, not a numbered label
  const doi = parseReference('[9] K. He et al. Deep residual learning. In Proc. CVPR, pages 770–778, 2016. doi:10.1109/CVPR.2016.90');
  assert.deepEqual([doi.doi, doi.year, doi.venue], ['10.1109/CVPR.2016.90', '2016', 'Proc. CVPR']);
});

test('reads "Surname, I." author lists (ICML, APA, Springer)', () => {
  const d = parseReference('Doersch, C., Gupta, A., and Efros, A. A. Unsupervised visual representation learning by context prediction. In Proceedings of the IEEE International Conference on Computer Vision, pp. 1422–1430, 2015.');
  assert.deepEqual([d.authors, d.title, d.venue, d.year], [['C. Doersch', 'A. Gupta', 'A. A. Efros'], 'Unsupervised visual representation learning by context prediction', 'Proceedings of the IEEE International Conference on Computer Vision', '2015']);
  const k = parseReference('Kornblith, S., Shlens, J., and Le, Q. V. Do better ImageNet models transfer better? In CVPR, pp. 2661–2671, 2019.');
  assert.deepEqual([k.authors, k.title], [['S. Kornblith', 'J. Shlens', 'Q. V. Le'], 'Do better ImageNet models transfer better']);
  const lncs = parseReference('7. Krizhevsky, A., Sutskever, I., Hinton, G.E.: Imagenet classification with deep convolutional neural networks. In: NIPS. pp. 1106–1114 (2012)');
  assert.deepEqual([lncs.label, lncs.authors, lncs.title, lncs.venue, lncs.year], ['7', ['A. Krizhevsky', 'I. Sutskever', 'G.E. Hinton'], 'Imagenet classification with deep convolutional neural networks', 'NIPS', '2012']);
  const h = parseReference('Hadsell, R., Chopra, S., and LeCun, Y. Dimensionality reduction by learning an invariant mapping. In 2006 IEEE Computer Society Conference on Computer Vision and Pattern Recognition, pp. 1735–1742. IEEE, 2006.');
  assert.equal(h.venue, '2006 IEEE Computer Society Conference on Computer Vision and Pattern Recognition');
});

test('marks author–year citations whose reference holds an arXiv id or an accented name', () => {
  const text = 'puzzles (Noroozi & Favaro, 2016; Gidaris et al., 2018), and CPC (H´enaff et al., 2019) too.';
  const g = text.indexOf('Gidaris');
  assert.equal(authorYearMarker(text, g, g + 7, 'Gidaris, S., Singh, P., and Komodakis, N. Unsupervised representation learning by predicting image rotations. arXiv preprint arXiv:1803.07728, 2018.')?.text, 'Gidaris et al., 2018');
  const h = text.indexOf('H´');
  assert.equal(authorYearMarker(text, h, h + 7, 'Hénaff, O. J., Razavi, A. Data-efficient image recognition. arXiv preprint arXiv:1905.09272, 2019.')?.text, 'H´enaff et al., 2019');
});
