/**
 * Global rank arithmetic for a score-tied group. A tiebreak group does not
 * start at rank 1 unless it is the highest-scoring group: every player with
 * a higher preliminary score sits above it.
 */

/** Number of players ranked above a group with this preliminary score. */
export function rankOffsetForScore(scores: readonly number[], score: number): number {
  return scores.filter((value) => value > score).length;
}

/** Inclusive global rank range a tied group of `size` is contesting. */
export function groupRankRange(offset: number, size: number): { first: number; last: number } {
  return { first: offset + 1, last: offset + Math.max(1, size) };
}

export function groupRankRangeLabel(offset: number, size: number): string {
  const { first, last } = groupRankRange(offset, size);
  return first === last ? `本群爭第 ${first} 名` : `本群爭第 ${first}～${last} 名`;
}

/**
 * Global rank labels for ordered buckets inside one tied group, e.g. a
 * group contesting ranks 5-7 split as [1, 2] yields 第 5 名 / 第 6～7 名.
 */
export function bucketRankLabels(offset: number, bucketSizes: readonly number[]): string[] {
  let cursor = offset;
  return bucketSizes.map((size) => {
    const first = cursor + 1;
    const last = cursor + Math.max(1, size);
    cursor = last;
    return size <= 1 ? `第 ${first} 名` : `第 ${first}～${last} 名`;
  });
}
