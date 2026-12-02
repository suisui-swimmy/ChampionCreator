import type { EntityKind, SourceStatus } from "../data/localizationTypes";
import type { ResolveResult, ResolveStatus } from "../localization/resolver";
import type { HpEvent, HpEventEvaluation } from "./hpEvents";
import type { SpeedScenarioEvaluation } from "./speed";

declare const canonicalNameBrand: unique symbol;
declare const displayNameJaBrand: unique symbol;

export type CanonicalName<K extends EntityKind = EntityKind> = string & {
  readonly [canonicalNameBrand]: K;
};

export type DisplayNameJa = string & {
  readonly [displayNameJaBrand]: "displayNameJa";
};

export type ResolvedStatus = Extract<ResolveStatus, "exact" | "alias">;

export interface EntityRef<K extends EntityKind = EntityKind> {
  kind: K;
  canonicalName: CanonicalName<K>;
  calcId: string;
  displayNameJa: DisplayNameJa;
  sourceStatus: SourceStatus;
  resolvedBy: ResolvedStatus;
}

export type PokemonRef = EntityRef<"pokemon">;
export type MoveRef = EntityRef<"move">;
export type ItemRef = EntityRef<"item">;
export type AbilityRef = EntityRef<"ability">;
export type NatureRef = EntityRef<"nature">;
export type TypeRef = EntityRef<"type">;

export type StatKey = "hp" | "atk" | "def" | "spa" | "spd" | "spe";
export type DefenceSearchStatKey = "hp" | "def" | "spd";

export type StatTable<T = number> = Record<StatKey, T>;
export type RankStat = Exclude<StatKey, "hp">;
export type StatBoostTable = Partial<Record<RankStat, number>>;
export type PokemonStatus = "none" | "slp" | "psn" | "brn" | "frz" | "par" | "tox";
export type GameType = "singles" | "doubles";

export interface PokemonTypeOverride {
  types: [TypeRef] | [TypeRef, TypeRef];
  addedType?: TypeRef;
}

export interface Build {
  id: string;
  pokemon: PokemonRef;
  level: number;
  nature?: NatureRef;
  ivs: StatTable;
  statPoints?: StatTable;
  evs: StatTable;
  ability?: AbilityRef;
  item?: ItemRef;
  teraType?: TypeRef;
  typeOverride?: PokemonTypeOverride;
  isDynamaxed?: boolean;
  status?: Exclude<PokemonStatus, "none">;
}

export type Weather = "none" | "sun" | "rain" | "sand" | "snow";
export type Terrain = "none" | "electric" | "grassy" | "misty" | "psychic";

export interface FieldState {
  gameType: GameType;
  weather: Weather;
  terrain: Terrain;
}

export interface SideState {
  reflect: boolean;
  lightScreen: boolean;
  auroraVeil: boolean;
  helpingHand: boolean;
  tailwind?: boolean;
  friendGuard?: boolean;
}

export interface MovePowerOverride {
  value: number;
  source: "assisted" | "manual";
}

export interface BeatUpParticipant {
  pokemon: PokemonRef;
  powerOverride?: number;
}

export interface BeatUpMoveContext {
  kind: "beat-up";
  participants: BeatUpParticipant[];
}

export type MovePowerSource =
  | "standard"
  | "automatic"
  | "assisted"
  | "manual"
  | "fixed-damage"
  | "unsupported"
  | "status";

export interface MovePowerEvaluation {
  catalogBasePower: number;
  appliedBasePower?: number;
  source: MovePowerSource;
  perHitBasePowers?: number[];
  detailLabel?: string;
}

export interface ScenarioHit {
  id: string;
  attacker: Build;
  defenderStatus?: Exclude<PokemonStatus, "none">;
  /** Third-party abilities on the attacker's side at this attack. */
  allyAbilities?: AbilityRef[];
  /** Third-party abilities on the defender's side at this attack. */
  defenderAllyAbilities?: AbilityRef[];
  move: MoveRef;
  moveHits?: number;
  movePowerOverride?: MovePowerOverride;
  moveContext?: BeatUpMoveContext;
  hpEvents?: HpEvent[];
  field?: FieldState;
  constraint?: SurvivalConstraint;
  repeat: number;
  critical: boolean;
  attackerBoosts: StatBoostTable;
  defenderBoosts: StatBoostTable;
  attackerEntryBoostsSuppressed?: readonly RankStat[];
  defenderEntryBoostsSuppressed?: readonly RankStat[];
  attackerSide: SideState;
  defenderSide: SideState;
}

export interface SurvivalConstraint {
  enabled: boolean;
  requiredSurvivedHits: number;
  minSurvivalProbability: number;
}

export interface Scenario {
  id: string;
  label: string;
  enabled: boolean;
  hits: ScenarioHit[];
  field: FieldState;
  constraint: SurvivalConstraint;
}

export interface DamageRange {
  min: number;
  max: number;
  percentMin: number;
  percentMax: number;
}

export interface ScenarioHitEvaluation {
  hitId: string;
  damageRolls: number[];
  damageRollsByHit?: number[][];
  damageRange: DamageRange;
  description?: string;
  /** Optional while legacy fixtures and imported evaluations are migrated. */
  movePower?: MovePowerEvaluation;
}

export interface ScenarioEvaluation {
  scenarioId: string;
  passed: boolean;
  survivalProbability: number;
  requiredSurvivedHits: number;
  minSurvivalProbability: number;
  hitEvaluations: ScenarioHitEvaluation[];
  hpEventEvaluations?: HpEventEvaluation[];
  bottleneckLabel: string;
}

export interface DefenceStatPointCandidate {
  hp: number;
  def: number;
  spd: number;
}

export type DefenceEvCandidate = DefenceStatPointCandidate;

export interface BulkScore {
  physicalBulk: number;
  specialBulk: number;
  overallBulk: number;
}

export interface CandidateResult {
  id: string;
  rank: number;
  candidate: DefenceStatPointCandidate;
  bulkScore: BulkScore;
  appliedStatPoints: StatTable;
  appliedEvs: StatTable;
  usedStatPointBudget: number;
  remainingStatPointBudget: number;
  usedEvBudget: number;
  remainingEvBudget: number;
  passed: boolean;
  scenarioResults: ScenarioEvaluation[];
  speedResults?: SpeedScenarioEvaluation[];
  offenseResults?: import("../search/offenseSequence").OffenseSequenceEvaluation[];
  bottleneckLabel: string;
}

type ResolvedEntityResult<K extends EntityKind = EntityKind> = ResolveResult & {
  kind: K;
  status: ResolvedStatus;
  canonicalName: string;
  calcId: string;
  displayNameJa: string;
  sourceStatus: SourceStatus;
};

export const isResolvedEntityResult = <K extends EntityKind>(
  result: ResolveResult,
  kind?: K,
): result is ResolvedEntityResult<K> => {
  const hasResolvedStatus = result.status === "exact" || result.status === "alias";
  const hasResolvedNames = Boolean(result.canonicalName && result.calcId && result.displayNameJa && result.sourceStatus);
  return hasResolvedStatus && hasResolvedNames && (!kind || result.kind === kind);
};

export const toEntityRef = <K extends EntityKind>(
  result: ResolveResult,
  kind: K,
): EntityRef<K> | null => {
  if (!isResolvedEntityResult(result, kind)) {
    return null;
  }

  return {
    kind,
    canonicalName: result.canonicalName as CanonicalName<K>,
    calcId: result.calcId,
    displayNameJa: result.displayNameJa as DisplayNameJa,
    sourceStatus: result.sourceStatus,
    resolvedBy: result.status,
  };
};
