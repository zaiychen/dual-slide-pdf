export interface SearchableTextItem {
  str: string;
  hasEOL?: boolean;
  transform?: number[];
}

export interface TextSegment {
  /** Index within the filtered TextItem array (matches TextLayer.textDivs index 1:1) */
  itemIndex: number;
  start: number;
  end: number;
}

export interface TextMatchSlice {
  itemIndex: number;
  localStart: number;
  localEnd: number;
}

export interface PageTextMatch {
  /** Match index within the page (0-based) */
  matchIndexInPage: number;
  /** Character span inside concatenated page text */
  start: number;
  end: number;
  /** Exact per-span slices matching TextLayer.textDivs */
  slices: TextMatchSlice[];
  /** First overlapping item's PDF transform (if available) for vertical jump ratio */
  firstTransform?: number[];
}

export interface NormalizedPageText {
  fullText: string;
  segments: TextSegment[];
  items: SearchableTextItem[];
}

const ASCII_WORD_RE = /[A-Za-z0-9]/;

/**
 * Filter raw PDF.js `TextContent.items` to only actual text items matching `TextLayer.textDivs` 1:1.
 */
export function filterTextItems(rawItems: unknown[]): SearchableTextItem[] {
  const out: SearchableTextItem[] = [];
  for (const item of rawItems) {
    if (item && typeof item === 'object' && 'str' in item && typeof (item as { str: unknown }).str === 'string') {
      const candidate = item as { str: string; hasEOL?: boolean; transform?: number[] };
      out.push({
        str: candidate.str,
        hasEOL: candidate.hasEOL,
        transform: Array.isArray(candidate.transform) ? candidate.transform : undefined,
      });
    }
  }
  return out;
}

/**
 * Build a searchable string preserving 1:1 item index correspondence with `TextLayer.textDivs`.
 * Inserts a virtual space across EOL breaks ONLY between two ASCII alphanumeric chars so
 * English wrapped lines match `"hello world"` while CJK wrapped lines still match `"神经网络"`.
 */
export function buildNormalizedPageText(items: SearchableTextItem[]): NormalizedPageText {
  let fullText = '';
  const segments: TextSegment[] = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const start = fullText.length;
    fullText += item.str;
    const end = fullText.length;
    segments.push({ itemIndex: i, start, end });

    if (item.hasEOL && i + 1 < items.length) {
      const nextStr = items[i + 1].str;
      if (item.str.length > 0 && nextStr.length > 0) {
        const lastCh = item.str[item.str.length - 1];
        const firstCh = nextStr[0];
        if (ASCII_WORD_RE.test(lastCh) && ASCII_WORD_RE.test(firstCh)) {
          fullText += ' ';
        }
      }
    }
  }

  return { fullText, segments, items };
}

/**
 * Find all occurrences of `query` within a normalized page text and map each match back
 * to exact `(itemIndex, localStart, localEnd)` slices aligned with `TextLayer.textDivs`.
 */
export function findMatchesInPageText(
  normalized: NormalizedPageText,
  query: string,
  caseSensitive = false,
  maxMatches = 200
): PageTextMatch[] {
  if (!query || normalized.fullText.length === 0 || maxMatches <= 0) return [];

  const haystack = caseSensitive ? normalized.fullText : normalized.fullText.toLowerCase();
  const needle = caseSensitive ? query : query.toLowerCase();
  if (needle.length === 0) return [];

  const matches: PageTextMatch[] = [];
  const { segments, items } = normalized;
  let segCursor = 0;
  let searchFrom = 0;

  while (matches.length < maxMatches) {
    const pos = haystack.indexOf(needle, searchFrom);
    if (pos === -1) break;

    const end = pos + needle.length;

    // Advance segment cursor monotonically (matches are strictly increasing in offset)
    while (segCursor < segments.length && segments[segCursor].end <= pos) {
      segCursor += 1;
    }

    const slices: TextMatchSlice[] = [];
    let firstTransform: number[] | undefined;

    for (let s = segCursor; s < segments.length && segments[s].start < end; s++) {
      const seg = segments[s];
      if (seg.end <= seg.start) continue;
      const overlapStart = Math.max(pos, seg.start);
      const overlapEnd = Math.min(end, seg.end);
      if (overlapEnd <= overlapStart) continue;

      if (!firstTransform) {
        firstTransform = items[seg.itemIndex]?.transform;
      }

      slices.push({
        itemIndex: seg.itemIndex,
        localStart: overlapStart - seg.start,
        localEnd: overlapEnd - seg.start,
      });
    }

    if (slices.length > 0) {
      matches.push({
        matchIndexInPage: matches.length,
        start: pos,
        end,
        slices,
        firstTransform,
      });
    }

    searchFrom = pos + Math.max(1, needle.length);
  }

  return matches;
}
