import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { screenParametricCandidatesWithInt8 } from "../engine/floodSurrogate";
import {
  DEFAULT_OPTIMIZATION_HORIZON_SEC,
  buildCandidatePlans,
  rankCandidates,
} from "../engine/planOptimizer";
import { OptimizationCancelledError, sharedOptimizerPool } from "../engine/planOptimizerPool";
import type {
  AiStrategyOption,
  ScenarioId,
  SimulationParameters,
  StormProfile,
} from "../engine/types";

export type OptimizerStatus = "idle" | "running" | "done" | "error";

export interface OptimizerProgress {
  done: number;
  total: number;
}

export function optimizerCacheKey(
  scenarioId: ScenarioId,
  parameters: SimulationParameters,
  profile: StormProfile,
): string {
  const rainPart =
    profile === "chicago-peak"
      ? "chicago"
      : String(Math.round(parameters.rainIntensityMmH / 5) * 5);
  const runoffPart =
    profile === "chicago-peak"
      ? "chicago"
      : parameters.runoffMultiplier.toFixed(1);
  return `${scenarioId}|${profile}|${rainPart}|${runoffPart}|${parameters.drainageEfficiency.toFixed(2)}|${parameters.manningN.toFixed(3)}`;
}

export function usePlanOptimizer(
  scenarioId: ScenarioId,
  parameters: SimulationParameters,
  stormProfile: StormProfile,
) {
  const cacheKey = useMemo(
    () => optimizerCacheKey(scenarioId, parameters, stormProfile),
    [scenarioId, parameters, stormProfile],
  );

  const [strategies, setStrategies] = useState<AiStrategyOption[] | null>(null);
  const [all, setAll] = useState<AiStrategyOption[] | null>(null);
  const [screeningInfo, setScreeningInfo] = useState<{ screenedCount: number; elapsedMs: number } | null>(null);
  const [status, setStatus] = useState<OptimizerStatus>("idle");
  const [progress, setProgress] = useState<OptimizerProgress>({ done: 0, total: 9 });

  const cacheRef = useRef(
    new Map<
      string,
      {
        top: AiStrategyOption[];
        all: AiStrategyOption[];
        screening: { screenedCount: number; elapsedMs: number } | null;
      }
    >(),
  );
  const versionRef = useRef(0);
  const inFlightRef = useRef<{ key: string; version: number; promise: Promise<AiStrategyOption[]> } | null>(null);
  const mountedRef = useRef(true);

  const latestRef = useRef({ scenarioId, parameters, stormProfile });
  latestRef.current = { scenarioId, parameters, stormProfile };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      versionRef.current += 1;
      sharedOptimizerPool.cancelAll();
    };
  }, []);

  useEffect(() => {
    const cached = cacheRef.current.get(cacheKey);
    if (cached) {
      versionRef.current += 1;
      inFlightRef.current = null;
      sharedOptimizerPool.cancelAll();
      setStrategies(cached.top);
      setAll(cached.all);
      setScreeningInfo(cached.screening);
      setStatus("done");
      setProgress({ done: 1 + cached.all.length, total: 1 + cached.all.length });
      return;
    }
    if (inFlightRef.current?.key.startsWith(`${scenarioId}|`)) {
      setStrategies(null);
      setAll(null);
      setScreeningInfo(null);
      setStatus("running");
      return;
    }
    versionRef.current += 1;
    inFlightRef.current = null;
    sharedOptimizerPool.cancelAll();
    setStrategies(null);
    setAll(null);
    setScreeningInfo(null);
    setStatus("idle");
    setProgress({ done: 0, total: 9 });
  }, [scenarioId]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = useCallback(
    (override?: Partial<SimulationParameters>, scenarioOverride?: ScenarioId): Promise<AiStrategyOption[]> => {
      const current = latestRef.current;
      const effParams = override ? { ...current.parameters, ...override } : current.parameters;
      const targetScenario = scenarioOverride ?? current.scenarioId;
      const targetProfile = override?.rainIntensityMmH !== undefined && current.stormProfile === "chicago-peak"
        ? "constant"
        : current.stormProfile;
      const key = optimizerCacheKey(targetScenario, effParams, targetProfile);

      const cached = cacheRef.current.get(key);
      if (cached) {
        if (mountedRef.current) {
          setStrategies(cached.top);
          setAll(cached.all);
          setScreeningInfo(cached.screening);
          setStatus("done");
          setProgress({ done: 1 + cached.all.length, total: 1 + cached.all.length });
        }
        return Promise.resolve(cached.top);
      }

      if (inFlightRef.current && inFlightRef.current.key === key) {
        return inFlightRef.current.promise;
      }

      const runVersion = ++versionRef.current;
      sharedOptimizerPool.cancelAll();

      if (mountedRef.current) {
        setStatus("running");
        setScreeningInfo(null);
        setProgress({ done: 0, total: 9 });
      }

      const promise = (async () => {
        try {
          const baseline = await sharedOptimizerPool.evaluate({
            scenarioId: targetScenario,
            plan: null,
            parameters: effParams,
            profile: targetProfile,
            horizonSec: DEFAULT_OPTIMIZATION_HORIZON_SEC,
            wantProbe: true,
          });
          if (!mountedRef.current || runVersion !== versionRef.current) {
            throw new OptimizationCancelledError();
          }
          setProgress({ done: 1, total: 9 });

          const probe = baseline.probe ?? {
            focusPeak: { x: 0, z: -14 },
            basinPeak: { x: 0, z: 36 },
            breach: { x: 0, z: -30 },
            breachFlow: { x: 0, z: 1 },
          };

          const screeningRes = await screenParametricCandidatesWithInt8(
            targetScenario,
            probe,
            effParams,
            targetProfile,
            24,
          );
          if (!mountedRef.current || runVersion !== versionRef.current) {
            throw new OptimizationCancelledError();
          }
          const nextScreening =
            screeningRes.screenedCount > 0
              ? { screenedCount: screeningRes.screenedCount, elapsedMs: screeningRes.elapsedMs }
              : null;
          setScreeningInfo(nextScreening);

          const baseCandidates = buildCandidatePlans(targetScenario, probe).filter(
            (c) => c.id !== "gen-shelter-only",
          );
          const candidates = [...baseCandidates, ...screeningRes.topCandidates];
          let completed = 1;
          if (mountedRef.current && runVersion === versionRef.current) {
            setProgress({ done: 1, total: 1 + candidates.length });
          }

          const evaluated = await Promise.all(
            candidates.map(async (candidate) => {
              const evaluation = await sharedOptimizerPool.evaluate({
                scenarioId: targetScenario,
                plan: candidate.plan,
                parameters: effParams,
                profile: targetProfile,
                horizonSec: DEFAULT_OPTIMIZATION_HORIZON_SEC,
                wantProbe: false,
              });
              completed += 1;
              if (mountedRef.current && runVersion === versionRef.current) {
                setProgress({ done: completed, total: 1 + candidates.length });
              }
              return { candidate, evaluation };
            }),
          );

          if (!mountedRef.current || runVersion !== versionRef.current) {
            throw new OptimizationCancelledError();
          }

          const ranked = rankCandidates(baseline, evaluated);
          cacheRef.current.set(key, { top: ranked.top, all: ranked.all, screening: nextScreening });
          setStrategies(ranked.top);
          setAll(ranked.all);
          setScreeningInfo(nextScreening);
          setStatus("done");
          setProgress({ done: 1 + candidates.length, total: 1 + candidates.length });
          return ranked.top;
        } catch (err) {
          if (err instanceof OptimizationCancelledError) {
            throw err;
          }
          if (mountedRef.current && runVersion === versionRef.current) {
            setStatus("error");
          }
          throw err;
        } finally {
          if (inFlightRef.current?.version === runVersion) {
            inFlightRef.current = null;
          }
        }
      })();

      inFlightRef.current = { key, version: runVersion, promise };
      return promise;
    },
    [],
  );

  return {
    strategies,
    all,
    screeningInfo,
    status,
    progress,
    cacheKey,
    run,
  };
}
