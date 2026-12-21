import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildNormalizedPageText,
  filterTextItems,
  findMatchesInPageText,
} from '../.test-dist/core/searchText.js';

test('filterTextItems keeps only items with string str', () => {
  const raw = [
    { type: 'beginMarkedContent' },
    { str: 'Hello', hasEOL: false },
    { type: 'endMarkedContent' },
    { str: 'World', hasEOL: true },
  ];
  const filtered = filterTextItems(raw);
  assert.equal(filtered.length, 2);
  assert.equal(filtered[0].str, 'Hello');
  assert.equal(filtered[1].str, 'World');
});

test('matches across adjacent spans and ASCII EOL break', () => {
  const items = [
    { str: 'Deep', hasEOL: true, transform: [1, 0, 0, 1, 10, 700] },
    { str: 'Learning', hasEOL: false, transform: [1, 0, 0, 1, 10, 680] },
    { str: ' rocks', hasEOL: false, transform: [1, 0, 0, 1, 60, 680] },
  ];
  const normalized = buildNormalizedPageText(items);
  assert.equal(normalized.fullText, 'Deep Learning rocks');

  const matches = findMatchesInPageText(normalized, 'deep learning', false);
  assert.equal(matches.length, 1);
  assert.deepEqual(matches[0].slices, [
    { itemIndex: 0, localStart: 0, localEnd: 4 },
    { itemIndex: 1, localStart: 0, localEnd: 8 },
  ]);
  assert.deepEqual(matches[0].firstTransform, [1, 0, 0, 1, 10, 700]);
});

test('matches Chinese text across EOL without inserting space', () => {
  const items = [
    { str: '神经', hasEOL: true },
    { str: '网络模型', hasEOL: false },
  ];
  const normalized = buildNormalizedPageText(items);
  assert.equal(normalized.fullText, '神经网络模型');

  const matches = findMatchesInPageText(normalized, '神经网络', false);
  assert.equal(matches.length, 1);
  assert.deepEqual(matches[0].slices, [
    { itemIndex: 0, localStart: 0, localEnd: 2 },
    { itemIndex: 1, localStart: 0, localEnd: 2 },
  ]);
});

test('caseSensitive toggle filters accurately', () => {
  const items = [{ str: 'Alpha alpha ALPHA' }];
  const normalized = buildNormalizedPageText(items);
  assert.equal(findMatchesInPageText(normalized, 'alpha', false).length, 3);
  assert.equal(findMatchesInPageText(normalized, 'alpha', true).length, 1);
  assert.equal(findMatchesInPageText(normalized, 'Alpha', true).length, 1);
});
