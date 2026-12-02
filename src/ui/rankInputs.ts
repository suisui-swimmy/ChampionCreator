import type { RankStat, StatBoostTable } from "../domain/model";

const rankStats: readonly RankStat[] = ["atk", "def", "spa", "spd", "spe"];

export type RankInput = number | "auto";
export type RankInputs = Partial<Record<RankStat, RankInput>>;

export const resolveRankInputs = (base: StatBoostTable, inputs?: RankInputs) => {
  if (!inputs) return { boosts: base };

  const boosts = { ...base };
  const entryBoostsSuppressed: RankStat[] = [];
  for (const stat of rankStats) {
    const value = inputs[stat];
    if (value === undefined) continue;
    boosts[stat] = value === "auto" ? 0 : value;
    if (value !== "auto") entryBoostsSuppressed.push(stat);
  }
  return { boosts, entryBoostsSuppressed: entryBoostsSuppressed.length ? entryBoostsSuppressed : undefined };
};

export const validateRankInputs = (value: unknown): RankInputs => {
  if (typeof value === "object" && value !== null && !Array.isArray(value)
    && Object.entries(value).every(([key, rank]) => (
      rankStats.includes(key as RankStat)
      && (rank === "auto" || (typeof rank === "number" && Number.isInteger(rank) && rank >= -6 && rank <= 6))
    ))) {
    return { ...value };
  }
  throw new Error("条件JSONの能力ランク指定が不正です");
};
