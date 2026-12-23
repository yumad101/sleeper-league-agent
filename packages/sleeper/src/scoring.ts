const BONUS_KEYS = new Set(["bonus_pt_40p", "bonus_pt_50p"]);

// Scores one stat line with the league's scoring table. Stat keys that are
// not in the table are ignored, and a missing stat counts as 0.
export function fantasyPoints(
  stats: Record<string, number>,
  scoring: Record<string, number>,
): number {
  let total = 0;
  for (const [key, weight] of Object.entries(scoring)) {
    if (BONUS_KEYS.has(key)) continue;
    total += (stats[key] ?? 0) * weight;
  }
  const pts = stats.pts ?? 0;
  if (pts >= 40) total += scoring.bonus_pt_40p ?? 0;
  if (pts >= 50) total += scoring.bonus_pt_50p ?? 0;
  return Math.round(total * 100) / 100;
}
