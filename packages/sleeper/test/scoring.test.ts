import { describe, expect, it } from "vitest";
import { fantasyPoints } from "../src/scoring.js";

const scoring = {
  pts: 1,
  reb: 1.2,
  ast: 1.5,
  stl: 3,
  blk: 3,
  to: -1,
  tpm: 0.1,
  dd: 1,
  td: 5,
  bonus_pt_40p: 3,
  bonus_pt_50p: 5,
};

describe("fantasyPoints", () => {
  it("scores a line with the league settings", () => {
    const stats = { pts: 30, reb: 10, ast: 5, stl: 2, blk: 1, to: 3, tpm: 4, dd: 1 };
    expect(fantasyPoints(stats, scoring)).toBe(56.9);
  });

  it("applies both bonuses at 52 points", () => {
    expect(fantasyPoints({ pts: 52 }, scoring)).toBe(60);
  });

  it("ignores stat keys that are not in the scoring table", () => {
    expect(fantasyPoints({ pts: 10, mystery: 99 }, scoring)).toBe(10);
  });
});
