import { getJson, setJson, type Ctx } from "./context.js";
import { fetchCollection, OuraError } from "./oura.js";

export const CATEGORIES = [
  { id: "sleep", label: "Sleep", description: "Sleep scores, durations, stages, overnight HRV and heart rate", defaultOn: true },
  { id: "readiness", label: "Readiness", description: "Readiness scores, contributors and body temperature deviation", defaultOn: true },
  { id: "activity", label: "Activity", description: "Activity scores, steps, calories and time in activity zones", defaultOn: true },
  { id: "workouts", label: "Workouts", description: "Logged and auto-detected workouts", defaultOn: true },
  { id: "heart_rate", label: "Heart rate", description: "Daytime and overnight heart rate, summarised per hour", defaultOn: true },
  { id: "stress", label: "Stress & resilience", description: "Daytime stress, recovery time and resilience level", defaultOn: true },
  { id: "spo2", label: "Blood oxygen", description: "Average blood oxygen during sleep", defaultOn: true },
  { id: "fitness", label: "Cardio fitness", description: "VO2 max and cardiovascular age", defaultOn: true },
  { id: "sessions", label: "Sessions", description: "Meditation, breathing and other guided sessions", defaultOn: true },
  { id: "tags", label: "Tags", description: "Tags and notes you entered in the Oura app", defaultOn: false },
  { id: "profile", label: "Profile", description: "Age, weight, height and biological sex", defaultOn: false },
] as const;

export type CategoryId = (typeof CATEGORIES)[number]["id"];
export type Sharing = Record<CategoryId, boolean>;

const SHARING_KEY = "h:sharing";

export const getSharing = async (ctx: Ctx): Promise<Sharing> => {
  const saved = (await getJson<Partial<Sharing>>(ctx.store, SHARING_KEY)) ?? {};
  return Object.fromEntries(CATEGORIES.map((c) => [c.id, saved[c.id] ?? c.defaultOn])) as Sharing;
};

export const updateSharing = async (ctx: Ctx, changes: Record<string, unknown>): Promise<Sharing> => {
  const next = await getSharing(ctx);
  for (const category of CATEGORIES) {
    if (typeof changes[category.id] === "boolean") next[category.id] = changes[category.id] as boolean;
  }
  await setJson(ctx.store, SHARING_KEY, next);
  return next;
};

// ── Dates ─────────────────────────────────────────────────────────────────

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_RANGE_DAYS = 92;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const addDays = (day: string, days: number) => isoDay(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS);

interface DayRange {
  start: string;
  end: string;
}

/** Resolves an inclusive day range; defaults to the last 7 days. */
export const resolveRange = (ctx: Ctx, args: Record<string, unknown>, defaultDays = 7): DayRange => {
  const valid = (value: unknown): value is string =>
    typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
  for (const key of ["start_date", "end_date"]) {
    if (args[key] !== undefined && !valid(args[key])) throw new OuraError(`${key} must be a date in YYYY-MM-DD format.`);
  }
  // "Today" is taken one day ahead of UTC so the owner's current day is always included.
  const end = valid(args.end_date) ? args.end_date : isoDay(ctx.now() + DAY_MS);
  const start = valid(args.start_date) ? args.start_date : addDays(end, -defaultDays);
  if (start > end) throw new OuraError("start_date must not be after end_date.");
  if ((Date.parse(end) - Date.parse(start)) / DAY_MS > MAX_RANGE_DAYS) {
    throw new OuraError(`The date range is too long. Ask for at most ${MAX_RANGE_DAYS} days at a time.`);
  }
  return { start, end };
};

type Row = Record<string, unknown>;

const daily = (ctx: Ctx, path: string, range: DayRange) =>
  fetchCollection(ctx, path, { start_date: range.start, end_date: range.end });

/**
 * Sleep periods are stored under the day they end, and Oura's date filter on this
 * endpoint excludes the last day, so ask for one more day and filter by `day`.
 */
const sleepPeriods = async (ctx: Ctx, range: DayRange): Promise<Row[]> => {
  const rows = await fetchCollection(ctx, "sleep", { start_date: addDays(range.start, -1), end_date: addDays(range.end, 1) });
  return rows.filter((r) => typeof r.day === "string" && r.day >= range.start && r.day <= range.end && r.type !== "deleted");
};

const omit = (row: Row, keys: string[]): Row => Object.fromEntries(Object.entries(row).filter(([k]) => !keys.includes(k)));
const hours = (seconds: unknown) => (typeof seconds === "number" ? Math.round((seconds / 3600) * 100) / 100 : null);
const num = (value: unknown) => (typeof value === "number" ? value : null);

// Per-sample time series: far too large for a chat context and not useful to a trainer.
const SLEEP_SERIES = ["heart_rate", "hrv", "movement_30_sec", "sleep_phase_5_min", "sleep_phase_30_sec", "app_sleep_phase_5_min", "ring_id", "sleep_algorithm_version", "sleep_analysis_reason", "low_battery_alert"];
const ACTIVITY_SERIES = ["class_5_min", "met"];
const SESSION_SERIES = ["heart_rate", "heart_rate_variability", "motion_count"];

export interface DaySummary {
  day: string;
  sleep_score: number | null;
  readiness_score: number | null;
  activity_score: number | null;
  total_sleep_hours: number | null;
  time_in_bed_hours: number | null;
  sleep_efficiency: number | null;
  average_hrv: number | null;
  lowest_heart_rate: number | null;
  temperature_deviation: number | null;
  steps: number | null;
  active_calories: number | null;
}

/** One row per day combining the headline numbers from sleep, readiness and activity. */
export const dailySummary = async (
  ctx: Ctx,
  range: DayRange,
  include: { sleep: boolean; readiness: boolean; activity: boolean },
): Promise<DaySummary[]> => {
  const none: Row[] = [];
  const [sleepScores, periods, readiness, activity] = await Promise.all([
    include.sleep ? daily(ctx, "daily_sleep", range) : none,
    include.sleep ? sleepPeriods(ctx, range) : none,
    include.readiness ? daily(ctx, "daily_readiness", range) : none,
    include.activity ? daily(ctx, "daily_activity", range) : none,
  ]);

  const days = new Map<string, DaySummary>();
  const row = (day: unknown): DaySummary | null => {
    if (typeof day !== "string") return null;
    let found = days.get(day);
    if (!found) {
      found = {
        day, sleep_score: null, readiness_score: null, activity_score: null, total_sleep_hours: null,
        time_in_bed_hours: null, sleep_efficiency: null, average_hrv: null, lowest_heart_rate: null,
        temperature_deviation: null, steps: null, active_calories: null,
      };
      days.set(day, found);
    }
    return found;
  };

  for (const s of sleepScores) {
    const r = row(s.day);
    if (r) r.sleep_score = num(s.score);
  }
  // The main sleep of a day is its longest period; naps are ignored here.
  for (const p of periods) {
    const r = row(p.day);
    const total = hours(p.total_sleep_duration);
    if (!r || total === null || (r.total_sleep_hours !== null && r.total_sleep_hours >= total)) continue;
    r.total_sleep_hours = total;
    r.time_in_bed_hours = hours(p.time_in_bed);
    r.sleep_efficiency = num(p.efficiency);
    r.average_hrv = num(p.average_hrv);
    r.lowest_heart_rate = num(p.lowest_heart_rate);
  }
  for (const d of readiness) {
    const r = row(d.day);
    if (r) {
      r.readiness_score = num(d.score);
      r.temperature_deviation = num(d.temperature_deviation);
    }
  }
  for (const a of activity) {
    const r = row(a.day);
    if (r) {
      r.activity_score = num(a.score);
      r.steps = num(a.steps);
      r.active_calories = num(a.active_calories);
    }
  }
  return [...days.values()].sort((a, b) => a.day.localeCompare(b.day));
};

// ── MCP tools ─────────────────────────────────────────────────────────────

const DATE_RANGE_SCHEMA = {
  type: "object",
  properties: {
    start_date: { type: "string", description: "First day, YYYY-MM-DD. Defaults to 7 days before end_date." },
    end_date: { type: "string", description: "Last day (inclusive), YYYY-MM-DD. Defaults to today." },
  },
  additionalProperties: false,
} as const;

export interface Tool {
  name: string;
  title: string;
  description: string;
  /** The tool is offered when any of these categories is shared. */
  categories: CategoryId[];
  inputSchema: Record<string, unknown>;
  run: (ctx: Ctx, args: Record<string, unknown>, sharing: Sharing) => Promise<unknown>;
}

export const TOOLS: Tool[] = [
  {
    name: "get_daily_summary",
    title: "Daily health summary",
    description:
      "Start here. One row per day with the headline Oura numbers: sleep, readiness and activity scores (0-100), total sleep hours, sleep efficiency, overnight average HRV (ms), lowest overnight heart rate (bpm), body temperature deviation (°C), steps and active calories. Use it for trends, recovery checks and deciding training load.",
    categories: ["sleep", "readiness", "activity"],
    inputSchema: DATE_RANGE_SCHEMA,
    run: (ctx, args, sharing) => dailySummary(ctx, resolveRange(ctx, args), sharing),
  },
  {
    name: "get_sleep_details",
    title: "Sleep details",
    description:
      "Detailed sleep data per night: bedtime, wake time, time in each sleep stage (seconds), latency, efficiency, restless periods, breathing rate, average and lowest heart rate, average HRV, plus the daily sleep score with its contributors. Includes naps.",
    categories: ["sleep"],
    inputSchema: DATE_RANGE_SCHEMA,
    run: async (ctx, args) => {
      const range = resolveRange(ctx, args);
      const [scores, periods] = await Promise.all([daily(ctx, "daily_sleep", range), sleepPeriods(ctx, range)]);
      return {
        daily_scores: scores.map((s) => omit(s, ["id", "timestamp"])),
        sleep_periods: periods.map((p) => omit(p, ["id", "readiness", ...SLEEP_SERIES])),
      };
    },
  },
  {
    name: "get_readiness",
    title: "Readiness",
    description:
      "Daily readiness score (0-100) with its contributors (HRV balance, resting heart rate, recovery index, sleep balance, previous day activity, body temperature) and temperature deviation. Use it to judge how recovered the person is.",
    categories: ["readiness"],
    inputSchema: DATE_RANGE_SCHEMA,
    run: async (ctx, args) => (await daily(ctx, "daily_readiness", resolveRange(ctx, args))).map((r) => omit(r, ["id", "timestamp"])),
  },
  {
    name: "get_activity",
    title: "Daily activity",
    description:
      "Daily activity: score, steps, active and total calories, walking-equivalent distance (m), seconds spent at high, medium and low intensity, sedentary and resting time, and activity score contributors.",
    categories: ["activity"],
    inputSchema: DATE_RANGE_SCHEMA,
    run: async (ctx, args) => (await daily(ctx, "daily_activity", resolveRange(ctx, args))).map((r) => omit(r, ["id", "timestamp", ...ACTIVITY_SERIES])),
  },
  {
    name: "get_workouts",
    title: "Workouts",
    description:
      "Workouts recorded by Oura or entered by the person: activity type, start and end time, intensity, calories, distance (m) and source.",
    categories: ["workouts"],
    inputSchema: DATE_RANGE_SCHEMA,
    run: async (ctx, args) => (await daily(ctx, "workout", resolveRange(ctx, args, 14))).map((r) => omit(r, ["id"])),
  },
  {
    name: "get_heart_rate",
    title: "Heart rate",
    description:
      "Heart rate summarised per hour (minimum, average, maximum bpm and what the person was doing: awake, rest, sleep, workout). Defaults to the last 24 hours; at most 7 days per call.",
    categories: ["heart_rate"],
    inputSchema: {
      type: "object",
      properties: {
        start_datetime: { type: "string", description: "Start, ISO 8601 (e.g. 2026-01-31T00:00:00Z). Defaults to 24 hours before end_datetime." },
        end_datetime: { type: "string", description: "End, ISO 8601. Defaults to now." },
      },
      additionalProperties: false,
    },
    run: async (ctx, args) => {
      const parse = (key: string, fallback: number) => {
        if (args[key] === undefined) return fallback;
        const ms = typeof args[key] === "string" ? Date.parse(args[key] as string) : NaN;
        if (Number.isNaN(ms)) throw new OuraError(`${key} must be an ISO 8601 date-time.`);
        return ms;
      };
      const end = parse("end_datetime", ctx.now());
      const start = parse("start_datetime", end - DAY_MS);
      if (start >= end) throw new OuraError("start_datetime must be before end_datetime.");
      if (end - start > 7 * DAY_MS) throw new OuraError("Ask for at most 7 days of heart rate at a time.");
      const samples = await fetchCollection(ctx, "heartrate", {
        start_datetime: new Date(start).toISOString(),
        end_datetime: new Date(end).toISOString(),
      });
      const byHour = new Map<string, { bpm: number[]; sources: Set<string> }>();
      for (const s of samples) {
        if (typeof s.timestamp !== "string" || typeof s.bpm !== "number") continue;
        const hour = `${s.timestamp.slice(0, 13)}:00Z`;
        const bucket = byHour.get(hour) ?? { bpm: [], sources: new Set<string>() };
        bucket.bpm.push(s.bpm);
        if (typeof s.source === "string") bucket.sources.add(s.source);
        byHour.set(hour, bucket);
      }
      return [...byHour.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([hour, { bpm, sources }]) => ({
          hour_utc: hour,
          min_bpm: Math.min(...bpm),
          avg_bpm: Math.round(bpm.reduce((sum, v) => sum + v, 0) / bpm.length),
          max_bpm: Math.max(...bpm),
          samples: bpm.length,
          sources: [...sources],
        }));
    },
  },
  {
    name: "get_stress_and_resilience",
    title: "Stress and resilience",
    description:
      "Daily daytime stress (seconds in high stress and in recovery, and the day's summary) and resilience level with its contributors.",
    categories: ["stress"],
    inputSchema: DATE_RANGE_SCHEMA,
    run: async (ctx, args) => {
      const range = resolveRange(ctx, args);
      const [stress, resilience] = await Promise.all([daily(ctx, "daily_stress", range), daily(ctx, "daily_resilience", range)]);
      return { daily_stress: stress.map((r) => omit(r, ["id"])), daily_resilience: resilience.map((r) => omit(r, ["id"])) };
    },
  },
  {
    name: "get_blood_oxygen",
    title: "Blood oxygen",
    description: "Average blood oxygen saturation (SpO2 %) during sleep and breathing disturbance index, per night.",
    categories: ["spo2"],
    inputSchema: DATE_RANGE_SCHEMA,
    run: async (ctx, args) => (await daily(ctx, "daily_spo2", resolveRange(ctx, args))).map((r) => omit(r, ["id"])),
  },
  {
    name: "get_cardio_fitness",
    title: "Cardio fitness",
    description: "VO2 max estimates and cardiovascular (vascular) age. These change slowly; a 30-90 day range is most useful.",
    categories: ["fitness"],
    inputSchema: DATE_RANGE_SCHEMA,
    run: async (ctx, args) => {
      const range = resolveRange(ctx, args, 30);
      const [vo2, age] = await Promise.all([daily(ctx, "vO2_max", range), daily(ctx, "daily_cardiovascular_age", range)]);
      return { vo2_max: vo2.map((r) => omit(r, ["id"])), cardiovascular_age: age.map((r) => omit(r, ["id"])) };
    },
  },
  {
    name: "get_sessions",
    title: "Sessions",
    description: "Guided and unguided sessions (meditation, breathing, naps, relaxation): type, start and end time, and mood.",
    categories: ["sessions"],
    inputSchema: DATE_RANGE_SCHEMA,
    run: async (ctx, args) => (await daily(ctx, "session", resolveRange(ctx, args, 14))).map((r) => omit(r, ["id", ...SESSION_SERIES])),
  },
  {
    name: "get_tags",
    title: "Tags",
    description: "Tags and notes the person entered in the Oura app (for example alcohol, caffeine, illness, travel), with times and comments.",
    categories: ["tags"],
    inputSchema: DATE_RANGE_SCHEMA,
    run: async (ctx, args) => (await daily(ctx, "enhanced_tag", resolveRange(ctx, args, 14))).map((r) => omit(r, ["id"])),
  },
  {
    name: "get_profile",
    title: "Profile",
    description: "The person's age, weight (kg), height (m) and biological sex as recorded in Oura.",
    categories: ["profile"],
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: async (ctx) => {
      const [info] = await fetchCollection(ctx, "personal_info", {});
      return info ? omit(info, ["id", "email"]) : {};
    },
  },
];

export const availableTools = (sharing: Sharing): Tool[] =>
  TOOLS.filter((tool) => tool.categories.some((category) => sharing[category]));
