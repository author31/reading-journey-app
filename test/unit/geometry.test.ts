import assert from 'node:assert/strict';
import { test } from 'node:test';
import { missedFirstChar } from '../../src/pdf/geometry.ts';

test('a selection that skipped the first letter of a word takes it back', () => {
  assert.equal(missedFirstChar('Recurrent models', 1, false), true);
  assert.equal(missedFirstChar('Recurrent models', 11, false), true, 'a word inside the line');
  assert.equal(missedFirstChar('A model', 1, true), true, 'a one-letter word the pointer was on');
});

test('selections that start where they should are left alone', () => {
  assert.equal(missedFirstChar('Recurrent models', 0, false), false);
  assert.equal(missedFirstChar('Recurrent models', 10, true), false, 'a space is not taken in');
  assert.equal(missedFirstChar('Recurrent models', 4, false), false, 'deliberately inside a word');
  assert.equal(missedFirstChar('A model', 1, false), false);
  assert.equal(missedFirstChar('(see below)', 1, false), false);
});
