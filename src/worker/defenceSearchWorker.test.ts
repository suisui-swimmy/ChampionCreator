import { describe, expect, it } from "vitest";
import { toSmogonPokemon } from "../calc/smogonAdapter";
import type { EntityKind } from "../data/localizationTypes";
import { statPointTableToSmogonEvs } from "../domain/championsStats";
import type { Build, EntityRef, FieldState, Scenario, ScenarioHit, SideState, StatTable } from "../domain/model";
import { toEntityRef } from "../domain/model";
import { resolveEntity } from "../localization/resolver";
import { applyDefenceStatPointCandidate, evaluateCandidate, finalizeDefenceSearchResults, searchDefenceCandidates } from "../search/defenceSearch";
import { buildDefenceSearchInput, buildSpeedConditionsFromScenarios } from "../ui/defenceSearchUi";
import { createTrickRoomFixture } from "../ui/testFixtures/speedIntegration";
import {
  DefenceSearchWorkerClient,
  isCurrentWorkerMessage,
  type DefenceSearchWorkerLike,
} from "./defenceSearchWorkerClient";
import {
  runDefenceSearchWorkerTask,
  runMaximizeRemainingBulkWorkerTask,
  type DefenceSearchWorkerMessage,
  type DefenceSearchWorkerRequest,
} from "./defenceSearchWorker";

describe("fixed speed conditions across Worker results", () => {
  it.each([9, 10, 11])("filters S%s in both partial and complete results", async (spe) => {
    const { target, scenarios } = createTrickRoomFixture(spe);
    // Deliberately bypass UI preflight: the Worker must independently enforce S.
    const input = buildDefenceSearchInput(target, scenarios);
    const speedConditions = buildSpeedConditionsFromScenarios(target, scenarios);
    const options = { maxResults: null, searchStatKeys: input.searchStatKeys, speedConditions,
      partialResultInterval: 100, yieldEvery: 10000 };
    const messages: DefenceSearchWorkerMessage[] = [];
    await runDefenceSearchWorkerTask({ type: "start", requestId: "fixed-speed", ...input, options },
      (message) => messages.push(message));
    const complete = messages.find((message) => message.type === "complete");
    expect(complete?.type).toBe("complete");
    if (complete?.type !== "complete") throw new Error("Missing completion");
    const partials = messages.filter((message) => message.type === "partialResult");
    if (spe === 9) {
      expect(complete.candidates.length).toBeGreaterThan(0);
      expect(partials.length).toBeGreaterThan(0);
      expect(complete.passingCandidateCount).toBe(complete.candidates.length);
      expect(complete.candidates).toEqual(searchDefenceCandidates(input.build, input.scenarios, options));
      for (const candidate of [...complete.candidates, ...partials.flatMap((message) => message.candidates)]) {
        expect(candidate.appliedStatPoints.spe).toBe(9);
        expect(candidate.speedResults?.[0].result).toMatchObject({ statPoints: 9, actualSpeed: 79, targetSpeed: 80, passed: true });
      }
    } else {
      expect(complete.candidates).toEqual([]);
      expect(complete.passingCandidateCount).toBe(0);
      expect(partials).toEqual([]);
      expect(complete.strictestFailureLabel).toContain(`現在S${spe + 70}`);
    }
  });

  it("rechecks speed when finalizing previously accepted defence candidates", () => {
    const { target, scenarios } = createTrickRoomFixture(11);
    const input = buildDefenceSearchInput(target, scenarios);
    const acceptedWithoutSpeed = evaluateCandidate(input.build, input.scenarios, { hp: 2, def: 26, spd: 0 });
    expect(acceptedWithoutSpeed.passed).toBe(true);
    expect(finalizeDefenceSearchResults(input.build, input.scenarios, [acceptedWithoutSpeed], {
      speedConditions: buildSpeedConditionsFromScenarios(target, scenarios),
    })).toEqual([]);
  });
});

const mustResolve = <K extends EntityKind>(kind: K, input: string): EntityRef<K> => {
  const ref = toEntityRef(resolveEntity(kind, input), kind);
  if (!ref) {
    throw new Error(`Expected ${kind}:${input} to resolve`);
  }
  return ref;
};

const defaultIvs: StatTable = {
  hp: 31,
  atk: 31,
  def: 31,
  spa: 31,
  spd: 31,
  spe: 31,
};

const zeroEvs: StatTable = {
  hp: 0,
  atk: 0,
  def: 0,
  spa: 0,
  spd: 0,
  spe: 0,
};

const emptySide: SideState = {
  reflect: false,
  lightScreen: false,
  auroraVeil: false,
  helpingHand: false,
};

const emptyField: FieldState = {
  gameType: "singles",
  weather: "none",
  terrain: "none",
};

const makeBuild = (
  id: string,
  pokemonInput: string,
  evs: StatTable = zeroEvs,
  level = 50,
  natureInput?: string,
): Build => ({
  id,
  pokemon: mustResolve("pokemon", pokemonInput),
  level,
  nature: natureInput ? mustResolve("nature", natureInput) : undefined,
  ivs: defaultIvs,
  evs,
});

const makeHit = (
  id: string,
  attacker: Build,
  moveInput: string,
  repeat = 1,
): ScenarioHit => ({
  id,
  attacker,
  move: mustResolve("move", moveInput),
  repeat,
  critical: false,
  attackerBoosts: {},
  defenderBoosts: {},
  attackerSide: emptySide,
  defenderSide: emptySide,
});

const makeScenario = (
  id: string,
  hits: ScenarioHit[],
  requiredSurvivedHits: number,
  minSurvivalProbability: number,
): Scenario => ({
  id,
  label: id,
  enabled: true,
  hits,
  field: emptyField,
  constraint: {
    enabled: true,
    requiredSurvivedHits,
    minSurvivalProbability,
  },
});

class FakeWorker implements DefenceSearchWorkerLike {
  sentMessages: DefenceSearchWorkerRequest[] = [];
  private listener: ((event: MessageEvent<DefenceSearchWorkerMessage>) => void) | null = null;

  postMessage(message: DefenceSearchWorkerRequest): void {
    this.sentMessages.push(message);
  }

  addEventListener(
    _type: "message",
    listener: (event: MessageEvent<DefenceSearchWorkerMessage>) => void,
  ): void {
    this.listener = listener;
  }

  removeEventListener(): void {
    this.listener = null;
  }

  emit(message: DefenceSearchWorkerMessage): void {
    this.listener?.({ data: message } as MessageEvent<DefenceSearchWorkerMessage>);
  }
}

describe("runDefenceSearchWorkerTask", () => {
  it.each([["とくじょう", false, 0], ["とくじょう", true, 1], ["にげあし", false, 1]] as const)(
    "checks the same fixed spread against two Surf hits with %s and manual rank %s", async (ability, manualRank, expectedCount) => {
      const target = makeBuild("target", "Mew", zeroEvs, 100);
      const attacker = {
        ...makeBuild("attacker", "Tatsugiri-Droopy-Mega", zeroEvs, 100),
        ability: mustResolve("ability", ability),
      };
      const surf = makeHit("surf", attacker, "なみのり", 2);
      if (manualRank) {
        surf.attackerBoosts = { spa: 0 };
        surf.attackerEntryBoostsSuppressed = ["spa"];
      }
      const scenarios = [makeScenario("surf", [surf], 2, 1)];
      const messages: DefenceSearchWorkerMessage[] = [];
      await runDefenceSearchWorkerTask({
        type: "start", requestId: "special-order", build: target, scenarios,
        options: { searchStatKeys: [], maxResults: null },
      }, message => messages.push(message));
      expect(messages.find(message => message.type === "complete")).toMatchObject({
        passingCandidateCount: expectedCount,
        candidates: expectedCount ? [expect.objectContaining({ passed: true })] : [],
      });
    },
  );

  it("emits progress, partialResult, and complete messages with M4 search-compatible candidates", async () => {
    const defender = makeBuild("target", "カイリュー", { ...zeroEvs, atk: 252, spa: 252 });
    const attacker = makeBuild("attacker", "ピカチュウ", { ...zeroEvs, spa: 252 }, 1, "ひかえめ");
    const scenarios = [
      makeScenario("special", [makeHit("thunderbolt", attacker, "10まんボルト")], 1, 1),
    ];
    const messages: DefenceSearchWorkerMessage[] = [];

    await runDefenceSearchWorkerTask(
      {
        type: "start",
        requestId: "request-a",
        build: defender,
        scenarios,
        options: { maxResults: 1, progressInterval: 1, partialResultInterval: 1, yieldEvery: 1 },
      },
      (message) => messages.push(message),
    );

    const complete = messages.find((message) => message.type === "complete");
    const partial = messages.find((message) => message.type === "partialResult");

    expect(messages.some((message) => message.type === "progress")).toBe(true);
    expect(messages.some((message) => message.type === "partialResult")).toBe(true);
    expect(Math.max(
      ...messages
        .filter((message) => message.type === "progress")
        .map((message) => message.type === "progress" ? message.searchedCandidates : 0),
    )).toBeLessThan(10);
    expect(complete).toBeDefined();
    expect(complete?.type === "complete" ? complete.candidates : []).toEqual(
      searchDefenceCandidates(defender, scenarios, { maxResults: 1 }),
    );
    expect(partial?.type === "partialResult" ? partial.passingCandidateCount : 0).toBeGreaterThan(0);
    expect(complete?.type === "complete" ? complete.passingCandidateCount : 0).toBe(1);
    expect(complete?.type === "complete" ? complete.candidates[0].scenarioResults[0].hitEvaluations[0].description : "")
      .toContain("Thunderbolt");

    const partialCandidate = partial?.type === "partialResult" ? partial.candidates[0] : undefined;
    const completeCandidate = complete?.type === "complete" ? complete.candidates[0] : undefined;
    expect(partialCandidate?.bulkScore).toEqual(expect.objectContaining({
      physicalBulk: expect.any(Number),
      specialBulk: expect.any(Number),
      overallBulk: expect.any(Number),
    }));
    expect(completeCandidate?.bulkScore).toEqual(expect.objectContaining({
      physicalBulk: expect.any(Number),
      specialBulk: expect.any(Number),
      overallBulk: expect.any(Number),
    }));

    if (completeCandidate) {
      const appliedBuild = applyDefenceStatPointCandidate(defender, completeCandidate.candidate);
      const calculatedPokemon = toSmogonPokemon(appliedBuild);
      const actualHp = calculatedPokemon.maxHP();
      const actualDef = calculatedPokemon.stats.def;
      const actualSpd = calculatedPokemon.stats.spd;

      expect(completeCandidate.bulkScore).toEqual({
        physicalBulk: actualHp * actualDef,
        specialBulk: actualHp * actualSpd,
        overallBulk: (actualHp * actualDef * actualSpd) / (actualDef + actualSpd),
      });
    }
  });

  it("keeps partial results capped while completing with every passing candidate", async () => {
    const defender = makeBuild("target", "カイリュー", { ...zeroEvs, atk: 252, spa: 252 });
    const attacker = makeBuild("attacker", "ピチュー", zeroEvs, 1);
    const scenarios = [
      makeScenario("easy", [makeHit("quick-attack", attacker, "でんこうせっか")], 1, 1),
    ];
    const messages: DefenceSearchWorkerMessage[] = [];

    await runDefenceSearchWorkerTask(
      {
        type: "start",
        requestId: "request-all",
        build: defender,
        scenarios,
        options: { maxResults: null, partialResultLimit: 2, progressInterval: 1, partialResultInterval: 1, yieldEvery: 1 },
      },
      (message) => messages.push(message),
    );

    const partials = messages.filter((message) => message.type === "partialResult");
    const complete = messages.find((message) => message.type === "complete");
    const allCandidates = searchDefenceCandidates(defender, scenarios, { maxResults: null });

    expect(partials.length).toBeGreaterThan(0);
    expect(partials.every((message) => message.type === "partialResult" && message.candidates.length <= 2)).toBe(true);
    expect(Math.max(...partials.map((message) => message.type === "partialResult" ? message.passingCandidateCount : 0)))
      .toBeGreaterThan(2);
    expect(complete?.type === "complete" ? complete.candidates : []).toEqual(allCandidates);
    expect(complete?.type === "complete" ? complete.passingCandidateCount : 0).toBe(allCandidates.length);
  });

  it("uses requested defence search stats for progress totals and final candidates", async () => {
    const defender = makeBuild("target", "カイリュー", { ...zeroEvs, atk: 252, spa: 252 });
    const attacker = makeBuild("attacker", "ピチュー", zeroEvs, 1);
    const scenarios = [
      makeScenario("easy", [makeHit("quick-attack", attacker, "でんこうせっか")], 1, 1),
    ];
    const messages: DefenceSearchWorkerMessage[] = [];

    await runDefenceSearchWorkerTask(
      {
        type: "start",
        requestId: "request-hb",
        build: defender,
        scenarios,
        options: {
          maxResults: null,
          searchStatKeys: ["hp", "def"],
          progressInterval: 1,
          partialResultInterval: 1,
          yieldEvery: 1,
        },
      },
      (message) => messages.push(message),
    );

    const progressMessages = messages.filter((message) => message.type === "progress");
    const complete = messages.find((message) => message.type === "complete");
    const expectedCandidates = searchDefenceCandidates(defender, scenarios, {
      maxResults: null,
      searchStatKeys: ["hp", "def"],
    });

    expect(progressMessages.every((message) => message.type === "progress" && message.totalCandidates === 6)).toBe(true);
    expect(complete?.type === "complete" ? complete.candidates : []).toEqual(expectedCandidates);
    expect(complete?.type === "complete" ? complete.candidates.every((candidate) => candidate.appliedStatPoints.spd === 0) : false)
      .toBe(true);
  });

  it("includes the closest failed candidate bottleneck when no candidates pass", async () => {
    const defender = makeBuild("target", "カイリュー", { ...zeroEvs, atk: 252, spa: 252 });
    const attacker = makeBuild("attacker", "ピカチュウ", { ...zeroEvs, spa: 252 }, 1, "ひかえめ");
    const scenarios = [
      makeScenario("missing", [makeHit("thunderbolt", attacker, "10まんボルト")], 2, 1),
    ];
    const messages: DefenceSearchWorkerMessage[] = [];

    await runDefenceSearchWorkerTask(
      {
        type: "start",
        requestId: "request-empty",
        build: defender,
        scenarios,
        options: { maxResults: 1, progressInterval: 1, yieldEvery: 1 },
      },
      (message) => messages.push(message),
    );

    const complete = messages.find((message) => message.type === "complete");

    expect(complete?.type === "complete" ? complete.candidates : []).toEqual([]);
    expect(complete?.type === "complete" ? complete.passingCandidateCount : -1).toBe(0);
    expect(complete?.type === "complete" ? complete.strictestFailureLabel : null).toBe("missing missing hits");
  });

  it("emits error messages with a readable reason", async () => {
    const messages: DefenceSearchWorkerMessage[] = [];

    await runDefenceSearchWorkerTask(
      {
        type: "start",
        requestId: "request-error",
        build: null as unknown as Build,
        scenarios: [],
      },
      (message) => messages.push(message),
    );

    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      type: "error",
      requestId: "request-error",
    });
    expect(messages[0].type === "error" ? messages[0].message : "").toContain("Cannot read");
  });

  it("stops cooperatively after cancellation without emitting partialResult or complete", async () => {
    const defender = makeBuild("target", "カイリュー", { ...zeroEvs, atk: 252, spa: 252 });
    const attacker = makeBuild("attacker", "ガブリアス", { ...zeroEvs, atk: 252 }, 50, "ようき");
    const scenarios = [
      makeScenario("hard", [makeHit("outrage", attacker, "げきりん")], 1, 1),
    ];
    const messages: DefenceSearchWorkerMessage[] = [];
    let canceled = false;

    await runDefenceSearchWorkerTask(
      {
        type: "start",
        requestId: "request-cancel",
        build: defender,
        scenarios,
        options: { maxResults: 1, progressInterval: 1, yieldEvery: 1 },
      },
      (message) => {
        messages.push(message);
        if (message.type === "progress") {
          canceled = true;
        }
      },
      () => canceled,
    );

    expect(messages.some((message) => message.type === "progress")).toBe(true);
    expect(messages.some((message) => message.type === "partialResult")).toBe(false);
    expect(messages.some((message) => message.type === "complete")).toBe(false);
  });
});

describe("runMaximizeRemainingBulkWorkerTask", () => {
  it("emits progress and complete messages for remaining bulk maximization", async () => {
    const statPoints = { hp: 8, atk: 0, def: 4, spa: 0, spd: 6, spe: 12 };
    const defender: Build = {
      ...makeBuild("target", "カイリュー", statPointTableToSmogonEvs(statPoints), 50, "おくびょう"),
      statPoints,
    };
    const messages: DefenceSearchWorkerMessage[] = [];

    await runMaximizeRemainingBulkWorkerTask(
      {
        type: "maximizeRemainingBulk",
        requestId: "bulk-request",
        options: { maxResults: 50 },
        input: {
          build: defender,
        },
      },
      (message) => messages.push(message),
    );

    const complete = messages.find((message) => message.type === "bulkComplete");

    expect(messages.some((message) => message.type === "bulkProgress")).toBe(true);
    expect(complete?.type === "bulkComplete" ? complete.result?.candidate.usedTotal : 0).toBe(66);
    if (complete?.type !== "bulkComplete") throw new Error("Expected bulk completion");
    expect(complete.results).toHaveLength(50);
    expect(complete.result).toEqual(complete.results[0]);
    expect(complete.results.every((result, index) => index === 0 || result.score.overallBulk <= complete.results[index - 1].score.overallBulk)).toBe(true);
    expect(complete?.type === "bulkComplete" ? complete.result?.score.overallBulkGain : 0).toBeGreaterThan(0);
  });

  it("cancels after allocation work has started and never publishes a completion", async () => {
    const points = { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 };
    const build = { ...makeBuild("target", "カイリュー", statPointTableToSmogonEvs(points)), statPoints: points };
    let canceled = false;
    const messages: DefenceSearchWorkerMessage[] = [];
    await runMaximizeRemainingBulkWorkerTask({ type: "maximizeRemainingBulk", requestId: "mid-bulk", input: { build } }, (message) => {
      messages.push(message);
      if (message.type === "bulkProgress" && message.searchedCandidates > 0) canceled = true;
    }, () => canceled);
    expect(canceled).toBe(true);
    expect(messages.some((message) => message.type === "bulkComplete")).toBe(false);
  });

  it("stops before emitting complete when canceled", async () => {
    const statPoints = { hp: 8, atk: 0, def: 4, spa: 0, spd: 6, spe: 12 };
    const defender: Build = {
      ...makeBuild("target", "カイリュー", statPointTableToSmogonEvs(statPoints), 50, "おくびょう"),
      statPoints,
    };
    const messages: DefenceSearchWorkerMessage[] = [];

    await runMaximizeRemainingBulkWorkerTask(
      {
        type: "maximizeRemainingBulk",
        requestId: "bulk-cancel",
        input: { build: defender },
      },
      (message) => messages.push(message),
      () => true,
    );

    expect(messages.some((message) => message.type === "bulkProgress")).toBe(true);
    expect(messages.some((message) => message.type === "bulkComplete")).toBe(false);
  });
});

describe("DefenceSearchWorkerClient", () => {
  it("discards messages whose requestId does not match the active request", () => {
    expect(isCurrentWorkerMessage({ type: "complete", requestId: "old", candidates: [], passingCandidateCount: 0 }, "current")).toBe(false);
    expect(isCurrentWorkerMessage({ type: "complete", requestId: "current", candidates: [], passingCandidateCount: 0 }, "current")).toBe(true);
  });

  it("posts start and cancel messages and does not adopt canceled request results", () => {
    const worker = new FakeWorker();
    const progressMessages: DefenceSearchWorkerMessage[] = [];
    const completeMessages: DefenceSearchWorkerMessage[] = [];
    const client = new DefenceSearchWorkerClient(worker);
    const defender = makeBuild("target", "カイリュー", { ...zeroEvs, atk: 252, spa: 252 });

    const activeRequest = client.start(defender, [], {
      requestId: "request-client",
      callbacks: {
        onProgress: (message) => progressMessages.push(message),
        onComplete: (message) => completeMessages.push(message),
      },
    });

    worker.emit({
      type: "progress",
      requestId: "other-request",
      searchedCandidates: 1,
      totalCandidates: 4,
      progress: 0.25,
    });
    worker.emit({
      type: "progress",
      requestId: "request-client",
      searchedCandidates: 1,
      totalCandidates: 4,
      progress: 0.25,
    });
    activeRequest.cancel();
    worker.emit({ type: "complete", requestId: "request-client", candidates: [], passingCandidateCount: 0 });

    expect(worker.sentMessages[0]).toMatchObject({ type: "start", requestId: "request-client" });
    expect(worker.sentMessages[1]).toEqual({ type: "cancel", requestId: "request-client" });
    expect(progressMessages).toHaveLength(1);
    expect(completeMessages).toHaveLength(0);

    client.dispose();
  });

  it("keeps serializable HP events in Worker start requests", () => {
    const worker = new FakeWorker();
    const client = new DefenceSearchWorkerClient(worker);
    const defender = makeBuild("target", "カイリュー");
    const attacker = makeBuild("attacker", "ピカチュウ");
    const hit = {
      ...makeHit("thunderbolt", attacker, "10まんボルト"),
      hpEvents: [{
        id: "sand-after-move",
        effectId: "sandstorm-damage",
        enabled: true,
        sequenceContext: "currentMove" as const,
      }],
    };
    const scenario = makeScenario("sand-scenario", [hit], 1, 1);

    client.start(defender, [scenario], { requestId: "request-with-hp-events" });

    expect(worker.sentMessages[0]).toMatchObject({
      type: "start",
      requestId: "request-with-hp-events",
      scenarios: [{
        hits: [{
          hpEvents: [{
            id: "sand-after-move",
            effectId: "sandstorm-damage",
            enabled: true,
            sequenceContext: "currentMove",
          }],
        }],
      }],
    });

    client.dispose();
  });

  it("posts bulk maximize requests and ignores stale bulk responses", () => {
    const worker = new FakeWorker();
    const progressMessages: DefenceSearchWorkerMessage[] = [];
    const completeMessages: DefenceSearchWorkerMessage[] = [];
    const client = new DefenceSearchWorkerClient(worker);
    const statPoints = { hp: 8, atk: 0, def: 4, spa: 0, spd: 6, spe: 12 };
    const defender: Build = {
      ...makeBuild("target", "カイリュー", statPointTableToSmogonEvs(statPoints), 50, "おくびょう"),
      statPoints,
    };

    const activeRequest = client.maximizeRemainingBulk({
      build: defender,
      allowNatureChange: false,
    }, {
      requestId: "bulk-client",
      callbacks: {
        onBulkProgress: (message) => progressMessages.push(message),
        onBulkComplete: (message) => completeMessages.push(message),
      },
    });

    worker.emit({
      type: "bulkProgress",
      requestId: "stale-bulk",
      searchedCandidates: 1,
      totalCandidates: 2,
      progress: 0.5,
    });
    worker.emit({
      type: "bulkProgress",
      requestId: "bulk-client",
      searchedCandidates: 1,
      totalCandidates: 2,
      progress: 0.5,
    });
    activeRequest.cancel();
    worker.emit({
      type: "bulkComplete",
      requestId: "bulk-client",
      result: null,
      results: [],
      searchedCandidates: 2,
      totalCandidates: 2,
    });

    expect(worker.sentMessages[0]).toMatchObject({ type: "maximizeRemainingBulk", requestId: "bulk-client" });
    expect(worker.sentMessages[1]).toEqual({ type: "cancel", requestId: "bulk-client" });
    expect(progressMessages).toHaveLength(1);
    expect(completeMessages).toHaveLength(0);

    client.dispose();
  });
});
