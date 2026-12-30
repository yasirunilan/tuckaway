import { describe, expect, it } from "vitest";

import { fakeEmbedding } from "@/lib/ai/fake";

import { closeMark, LOOSE_MEANING, RANKING_CASES, RANKING_FLOOR, RANKING_STRONG, rankingScore } from "./ranking-cases";

const cosine = (a: number[], b: number[]) => a.reduce((sum, value, index) => sum + value * b[index], 0);

const CASES = [...RANKING_CASES, LOOSE_MEANING];

describe.each(CASES.map((c) => [c.query, c] as const))("the ranking fixture for %j", (_query, c) => {
  const query = fakeEmbedding(c.query);

  it.each(c.items.map((item) => [item.name, item] as const))("the fake model gives %s the similarity the case is written for", (_name, item) => {
    const similarity = cosine(query, fakeEmbedding(item.note));
    expect(similarity).toBeCloseTo(item.similarity, 2);
    expect(Math.abs(similarity - item.similarity)).toBeLessThanOrEqual(0.005);
    // Each item is on its stated side of the floor: the case depends on it.
    expect(similarity >= RANKING_FLOOR).toBe(item.similarity >= RANKING_FLOOR);
    // And of the close mark, which decides whether a row found by meaning alone is loose (USE-92).
    const close = closeMark(RANKING_FLOOR, RANKING_STRONG);
    expect(similarity < close).toBe(item.similarity < close);
    const loose = item.words === 0 && item.similarity >= RANKING_FLOOR && item.similarity < close;
    expect(c.matched[item.name]?.includes("loose") ?? false).toBe(loose);
  });

  it("is ordered by the score the database gives, highest first", () => {
    const scored = c.items
      .filter((item) => item.words > 0 || item.similarity >= RANKING_FLOOR)
      .map((item) => ({ name: item.name, score: rankingScore(item.words, c.terms, item.similarity), words: item.words, similarity: item.similarity }))
      .sort((x, y) => y.score - x.score || y.words - x.words || y.similarity - x.similarity);
    expect(scored.map((item) => item.name)).toEqual(c.order);
  });

  it("shares no meaning with the other query", () => {
    for (const other of CASES.filter((o) => o !== c)) {
      for (const item of other.items) expect(cosine(query, fakeEmbedding(item.note))).toBeCloseTo(0, 6);
    }
  });
});

describe("the close mark", () => {
  it("is halfway between the floor and the strong mark, and never above the strong mark", () => {
    expect(closeMark(RANKING_FLOOR, RANKING_STRONG)).toBeCloseTo(0.375, 10);
    expect(closeMark(0.3, 0.6)).toBeCloseTo(0.45, 10);
    expect(closeMark(0, 1)).toBe(0.5);
    // At a floor of 1 the strong mark can only be 1 too: an exact match isn't loose.
    expect(closeMark(1, 1)).toBe(1);
  });
});

describe("the score", () => {
  it("counts a strong meaning match as much as holding every word, and never more", () => {
    expect(rankingScore(0, 3, RANKING_STRONG)).toBe(1);
    expect(rankingScore(0, 3, 0.99)).toBe(1);
    expect(rankingScore(3, 3, null)).toBe(1);
    expect(rankingScore(1, 3, null)).toBeCloseTo(1 / 3, 10);
    expect(rankingScore(0, 3, RANKING_FLOOR)).toBe(0);
    expect(rankingScore(0, 3, RANKING_FLOOR - 0.01)).toBe(0);
    expect(rankingScore(3, 3, 1)).toBe(2);
  });
});
