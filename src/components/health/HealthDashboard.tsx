import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api, type DaySummary } from "@/lib/healthApi";

const RANGES = [14, 30, 90] as const;

interface Series {
  key: keyof DaySummary;
  label: string;
  color: string;
  unit?: string;
}

const SCORES: Series[] = [
  { key: "sleep_score", label: "Sleep", color: "var(--viz-1)" },
  { key: "readiness_score", label: "Readiness", color: "var(--viz-2)" },
  { key: "activity_score", label: "Activity", color: "var(--viz-3)" },
];
const HRV: Series[] = [{ key: "average_hrv", label: "Average HRV", color: "var(--viz-1)", unit: " ms" }];
const RESTING_HR: Series[] = [{ key: "lowest_heart_rate", label: "Lowest heart rate", color: "var(--viz-1)", unit: " bpm" }];

const shortDay = (day: string) =>
  new Date(`${day}T00:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short" });
const longDay = (day: string) =>
  new Date(`${day}T00:00:00`).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
const fmt = (value: number | null | undefined, digits = 0) =>
  value === null || value === undefined ? "–" : value.toLocaleString(undefined, { maximumFractionDigits: digits });

const average = (days: DaySummary[], key: keyof DaySummary) => {
  const values = days.map((d) => d[key]).filter((v): v is number => typeof v === "number");
  return values.length ? values.reduce((sum, v) => sum + v, 0) / values.length : null;
};
/** The most recent day that has a value for this metric. */
const latest = (days: DaySummary[], key: keyof DaySummary) =>
  [...days].reverse().find((d) => typeof d[key] === "number");

const LineKey = ({ color }: { color: string }) => (
  <span aria-hidden className="inline-block h-0.5 w-3.5 shrink-0 rounded-full" style={{ background: color }} />
);

interface TooltipProps {
  active?: boolean;
  label?: string;
  payload?: { dataKey: string; value: number | null }[];
  series: Series[];
}

const ChartTooltip = ({ active, label, payload, series }: TooltipProps) => {
  if (!active || !label || !payload?.length) return null;
  return (
    <div className="rounded-md border bg-popover px-3 py-2 text-xs shadow-md">
      <div className="mb-1 text-muted-foreground">{longDay(label)}</div>
      {series.map((s) => {
        const value = payload.find((p) => p.dataKey === s.key)?.value;
        return (
          <div key={s.key} className="flex items-center gap-2">
            <LineKey color={s.color} />
            <span className="font-semibold text-foreground">
              {fmt(value, 1)}
              {typeof value === "number" ? s.unit : ""}
            </span>
            <span className="text-muted-foreground">{s.label}</span>
          </div>
        );
      })}
    </div>
  );
};

const TrendChart = ({ days, series, height }: { days: DaySummary[]; series: Series[]; height: number }) => (
  <ResponsiveContainer width="100%" height={height}>
    <LineChart data={days} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
      <CartesianGrid vertical={false} stroke="var(--viz-grid)" />
      <XAxis
        dataKey="day"
        tickFormatter={shortDay}
        tick={{ fill: "var(--viz-ink-2)", fontSize: 11 }}
        tickLine={false}
        axisLine={{ stroke: "var(--viz-axis)" }}
        minTickGap={32}
      />
      <YAxis
        width={36}
        domain={["auto", "auto"]}
        allowDecimals={false}
        tick={{ fill: "var(--viz-ink-2)", fontSize: 11 }}
        tickLine={false}
        axisLine={false}
      />
      <Tooltip
        content={<ChartTooltip series={series} />}
        cursor={{ stroke: "var(--viz-axis)", strokeWidth: 1 }}
        isAnimationActive={false}
      />
      {series.map((s) => (
        <Line
          key={s.key}
          dataKey={s.key}
          name={s.label}
          type="linear"
          stroke={s.color}
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          dot={days.length <= 1 ? { r: 4, fill: s.color, strokeWidth: 0 } : false}
          activeDot={{ r: 4, fill: s.color, stroke: "hsl(var(--card))", strokeWidth: 2 }}
          isAnimationActive={false}
        />
      ))}
    </LineChart>
  </ResponsiveContainer>
);

const StatTile = ({ label, value, unit, note }: { label: string; value: string; unit?: string; note: string }) => (
  <div className="rounded-lg border bg-card p-4">
    <div className="text-xs text-muted-foreground">{label}</div>
    <div className="mt-1 text-2xl font-semibold text-foreground">
      {value}
      {unit && value !== "–" && <span className="ml-1 text-sm font-normal text-muted-foreground">{unit}</span>}
    </div>
    <div className="mt-1 text-xs text-muted-foreground">{note}</div>
  </div>
);

const HealthDashboard = () => {
  const [range, setRange] = useState<(typeof RANGES)[number]>(14);
  const [showTable, setShowTable] = useState(false);
  const { data, error, isPending, isFetching } = useQuery({
    queryKey: ["health", "dashboard", range],
    queryFn: () => api<{ days: DaySummary[] }>("GET", `admin/dashboard?days=${range}`),
    placeholderData: keepPreviousData,
  });

  const days = data?.days ?? [];
  const tile = (label: string, key: keyof DaySummary, unit?: string, digits = 0) => {
    const day = latest(days, key);
    const avg = average(days, key);
    return (
      <StatTile
        key={key}
        label={label}
        value={fmt(day?.[key] as number | undefined, digits)}
        unit={unit}
        note={day ? `avg ${fmt(avg, digits)} · ${shortDay(day.day)}` : "No data"}
      />
    );
  };

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-1 text-xs text-muted-foreground">Period</span>
        {RANGES.map((r) => (
          <Button key={r} size="sm" variant={r === range ? "default" : "outline"} aria-pressed={r === range} onClick={() => setRange(r)}>
            {r} days
          </Button>
        ))}
        <Button size="sm" variant="ghost" className="ml-auto" aria-pressed={showTable} onClick={() => setShowTable(!showTable)}>
          {showTable ? "Show charts" : "Show table"}
        </Button>
      </div>

      {error ? (
        <Card>
          <CardContent className="p-6 text-sm text-muted-foreground">Could not load your Oura data: {error.message}</CardContent>
        </Card>
      ) : isPending ? (
        <Card>
          <CardContent className="p-6 text-sm text-muted-foreground">Loading your Oura data…</CardContent>
        </Card>
      ) : days.length === 0 ? (
        <Card>
          <CardContent className="p-6 text-sm text-muted-foreground">Oura has no data for this period yet.</CardContent>
        </Card>
      ) : (
        // While a new period loads, the previous render stays in place, dimmed.
        <div className={`space-y-4 transition-opacity ${isFetching ? "opacity-60" : ""}`}>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {tile("Sleep score", "sleep_score")}
            {tile("Readiness score", "readiness_score")}
            {tile("Activity score", "activity_score")}
            {tile("Total sleep", "total_sleep_hours", "h", 1)}
            {tile("Average HRV", "average_hrv", "ms")}
            {tile("Lowest heart rate", "lowest_heart_rate", "bpm")}
            {tile("Steps", "steps")}
            {tile("Temperature deviation", "temperature_deviation", "°C", 1)}
          </div>

          {showTable ? (
            <Card>
              <CardContent className="overflow-x-auto p-0">
                <Table className="text-xs tabular-nums">
                  <TableHeader>
                    <TableRow>
                      {["Day", "Sleep", "Readiness", "Activity", "Sleep h", "HRV ms", "Lowest HR", "Steps"].map((h) => (
                        <TableHead key={h} className={h === "Day" ? "" : "text-right"}>{h}</TableHead>
                      ))}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {[...days].reverse().map((d) => (
                      <TableRow key={d.day}>
                        <TableCell className="whitespace-nowrap">{longDay(d.day)}</TableCell>
                        <TableCell className="text-right">{fmt(d.sleep_score)}</TableCell>
                        <TableCell className="text-right">{fmt(d.readiness_score)}</TableCell>
                        <TableCell className="text-right">{fmt(d.activity_score)}</TableCell>
                        <TableCell className="text-right">{fmt(d.total_sleep_hours, 1)}</TableCell>
                        <TableCell className="text-right">{fmt(d.average_hrv)}</TableCell>
                        <TableCell className="text-right">{fmt(d.lowest_heart_rate)}</TableCell>
                        <TableCell className="text-right">{fmt(d.steps)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          ) : (
            <>
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-base">Daily scores</CardTitle>
                  <CardDescription>Out of 100. 85 and above is optimal, below 70 needs attention.</CardDescription>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 pt-2 text-xs text-muted-foreground">
                    {SCORES.map((s) => (
                      <span key={s.key} className="flex items-center gap-1.5">
                        <LineKey color={s.color} />
                        {s.label}
                      </span>
                    ))}
                  </div>
                </CardHeader>
                <CardContent className="pl-2">
                  <TrendChart days={days} series={SCORES} height={240} />
                </CardContent>
              </Card>
              <div className="grid gap-4 sm:grid-cols-2">
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-base">Overnight HRV</CardTitle>
                    <CardDescription>Average during main sleep, in milliseconds.</CardDescription>
                  </CardHeader>
                  <CardContent className="pl-2">
                    <TrendChart days={days} series={HRV} height={160} />
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-base">Lowest heart rate</CardTitle>
                    <CardDescription>Lowest during main sleep, in beats per minute.</CardDescription>
                  </CardHeader>
                  <CardContent className="pl-2">
                    <TrendChart days={days} series={RESTING_HR} height={160} />
                  </CardContent>
                </Card>
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
};

export default HealthDashboard;
