import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildLayoutMetrics,
  findVisibleRange,
  mapLeftToRightOffset,
  normalizedPositionToOffset,
  offsetToNormalizedPosition,
  PAGE_GAP,
  stepPageScrollOffset,
} from '../.test-dist/core/syncMath.js';

const uniformPages = [
  { pageNumber: 1, width: 600, height: 800 },
  { pageNumber: 2, width: 600, height: 800 },
  { pageNumber: 3, width: 600, height: 800 },
  { pageNumber: 4, width: 600, height: 800 },
];

const mixedPages = [
  { pageNumber: 1, width: 600, height: 1000 },
  { pageNumber: 2, width: 900, height: 600 },
  { pageNumber: 3, width: 600, height: 1200 },
];

test('uniform pages: (1,2) -> (1.5,2.5) -> (2,3) maps 1:1', () => {
  const m = buildLayoutMetrics(uniformPages, 'custom', 1, 800, 824, PAGE_GAP);
  assert.equal(mapLeftToRightOffset(0, m.slots, PAGE_GAP), m.slots[1].top);
  assert.equal(
    mapLeftToRightOffset(400, m.slots, PAGE_GAP),
    m.slots[1].top + 400
  );
  assert.equal(
    mapLeftToRightOffset(m.slots[1].top, m.slots, PAGE_GAP),
    m.slots[2].top
  );
});

test('mixed-height pages: normalized alignment stays exact and C0-continuous', () => {
  const m = buildLayoutMetrics(mixedPages, 'custom', 1, 1000, 800, PAGE_GAP);
  // Page 1 top (0) -> Page 2 top
  assert.equal(mapLeftToRightOffset(0, m.slots, PAGE_GAP), m.slots[1].top);
  // Page 1 middle (500 / 1000) -> Page 2 middle (300 / 600)
  assert.equal(mapLeftToRightOffset(500, m.slots, PAGE_GAP), m.slots[1].top + 300);
  // Page 1 bottom (1000) -> Page 2 bottom (600)
  assert.equal(mapLeftToRightOffset(1000, m.slots, PAGE_GAP), m.slots[1].top + 600);
  // Mid gap between 1 and 2 -> Mid gap between 2 and 3
  assert.equal(
    mapLeftToRightOffset(1000 + PAGE_GAP / 2, m.slots, PAGE_GAP),
    m.slots[1].top + 600 + PAGE_GAP / 2
  );
  // Page 2 top -> Page 3 top
  assert.equal(mapLeftToRightOffset(m.slots[1].top, m.slots, PAGE_GAP), m.slots[2].top);
  // Page 2 middle -> Page 3 middle (600 / 1200)
  assert.equal(
    mapLeftToRightOffset(m.slots[1].top + 300, m.slots, PAGE_GAP),
    m.slots[2].top + 600
  );
  // Page 3 top -> right pane completely past bottom of Page 3 (blank)
  assert.equal(
    mapLeftToRightOffset(m.slots[2].top, m.slots, PAGE_GAP),
    m.slots[2].top + m.slots[2].height + PAGE_GAP
  );
});

test('boundary allows scrolling last page to top of left pane even on tall viewport', () => {
  const m = buildLayoutMetrics(uniformPages, 'fit-height', 1, 900, 1200, PAGE_GAP);
  const lastSlot = m.slots[m.slots.length - 1];
  assert.ok(m.maxScrollTop >= lastSlot.top, 'maxScrollTop must allow page N to reach left top');
  const rightAtEnd = mapLeftToRightOffset(lastSlot.top, m.slots, PAGE_GAP);
  assert.ok(rightAtEnd >= lastSlot.top + lastSlot.height, 'right pane should be blank at page N');
  assert.equal(findVisibleRange(m.slots, rightAtEnd, 1200, m.topPad, 0), null);
});

test('single-page PDF keeps right pane blank', () => {
  const m = buildLayoutMetrics([{ pageNumber: 1, width: 600, height: 800 }], 'fit-height', 1, 700, 824);
  assert.equal(m.maxScrollTop, 0);
  const rightOff = mapLeftToRightOffset(0, m.slots, m.gap);
  assert.equal(findVisibleRange(m.slots, rightOff, 824, m.topPad, 0), null);
});

test('normalized roundtrip and discrete step', () => {
  const m = buildLayoutMetrics(mixedPages, 'custom', 1, 1000, 800, PAGE_GAP);
  const pos = offsetToNormalizedPosition(m.slots[1].top + 150, m.slots, PAGE_GAP);
  assert.equal(pos.index, 1);
  assert.equal(pos.inGap, false);
  assert.ok(Math.abs(pos.ratio - 0.25) < 1e-6);
  const restored = normalizedPositionToOffset(pos, m.slots, PAGE_GAP);
  assert.ok(Math.abs(restored - (m.slots[1].top + 150)) < 1e-6);

  assert.equal(stepPageScrollOffset(0, 1, m.slots, m.maxScrollTop), m.slots[1].top);
  assert.equal(stepPageScrollOffset(m.slots[1].top, -1, m.slots, m.maxScrollTop), 0);
});

test('visible range respects overscan buffer', () => {
  const pages = Array.from({ length: 20 }, (_, i) => ({
    pageNumber: i + 1,
    width: 600,
    height: 800,
  }));
  const m = buildLayoutMetrics(pages, 'custom', 1, 800, 800, PAGE_GAP);
  const range = findVisibleRange(m.slots, m.slots[10].top, 800, m.topPad, 2);
  assert.deepEqual(range, { start: 8, end: 12 });
});

test('fullscreen presentation mode shows strictly 2 Beamer slides auto-fitted and centered', () => {
  const beamer16x9 = Array.from({ length: 5 }, (_, i) => ({
    pageNumber: i + 1,
    width: 453.54,
    height: 255.12,
  }));
  const paneWidth = 720;
  const viewportHeight = 900;
  const m = buildLayoutMetrics(
    beamer16x9,
    'fit-height',
    1,
    paneWidth,
    viewportHeight,
    PAGE_GAP,
    undefined,
    undefined,
    { presentationMode: true }
  );

  // Each frame fills exactly 1 viewport height with 0 gap and centered slide
  assert.equal(m.gap, 0);
  assert.equal(m.topPad, 0);
  assert.equal(m.slots[0].frameHeight, viewportHeight);
  assert.ok(m.slots[0].width > paneWidth - 25 && m.slots[0].width <= paneWidth - 19);
  assert.ok(Math.abs(m.slots[0].top - (viewportHeight - m.slots[0].height) / 2) < 0.01);

  // At scrollTop = 0: strictly page 1 on left, strictly page 2 on right (never 4 slides!)
  const rightAtStart = mapLeftToRightOffset(0, m.slots, m.gap);
  assert.deepEqual(findVisibleRange(m.slots, 0, viewportHeight, m.topPad, 0), { start: 0, end: 0 });
  assert.deepEqual(findVisibleRange(m.slots, rightAtStart, viewportHeight, m.topPad, 0), { start: 1, end: 1 });

  // After stepping 1 slide: strictly page 2 on left, strictly page 3 on right
  const step1 = stepPageScrollOffset(0, 1, m.slots, m.maxScrollTop);
  assert.equal(step1, viewportHeight);
  const rightAtStep1 = mapLeftToRightOffset(step1, m.slots, m.gap);
  assert.deepEqual(findVisibleRange(m.slots, step1, viewportHeight, m.topPad, 0), { start: 1, end: 1 });
  assert.deepEqual(findVisibleRange(m.slots, rightAtStep1, viewportHeight, m.topPad, 0), { start: 2, end: 2 });

  // At last slide: left shows page 5, right is blank
  const lastTop = m.slots[4].frameTop;
  const rightAtLast = mapLeftToRightOffset(lastTop, m.slots, m.gap);
  assert.deepEqual(findVisibleRange(m.slots, lastTop, viewportHeight, m.topPad, 0), { start: 4, end: 4 });
  assert.equal(findVisibleRange(m.slots, rightAtLast, viewportHeight, m.topPad, 0), null);
});

test('fullscreen auto-fit scales small 4:3 Beamer slide above 4x on large 4K display', () => {
  const beamer4x3 = [
    { pageNumber: 1, width: 362.83, height: 272.13 },
    { pageNumber: 2, width: 362.83, height: 272.13 },
  ];
  const m = buildLayoutMetrics(
    beamer4x3,
    'fit-height',
    1,
    1920,
    2160,
    PAGE_GAP,
    undefined,
    undefined,
    { presentationMode: true }
  );
  assert.ok(m.slots[0].scale > 5.0, `expected scale > 5.0, got ${m.slots[0].scale}`);
  assert.ok(m.slots[0].width > 1895 && m.slots[0].width <= 1901);
});
