// The ```visualize block an answer can carry: one JSON object the side panel draws as an
// interactive chart, a structured card, or a small HTML frame in a locked-down sandbox. Parsing
// is strict and capped: an answer's JSON is model output and only ever drawn, never run here.

export interface VisualizeSource {
  title: string;
  url: string;
}
export interface VisualizePoint {
  label: string;
  value: number;
}
export interface VisualizeSeries {
  name: string;
  points: VisualizePoint[];
}
export interface VisualizeField {
  label: string;
  value: string;
}

interface Base {
  title?: string;
  caption?: string;
  sources: VisualizeSource[];
}
export type VisualizeSpec =
  | (Base & { type: "bar" | "line" | "pie"; unit?: string; series: VisualizeSeries[] })
  | (Base & {
      type: "card";
      subtitle?: string;
      image?: string;
      fields: VisualizeField[];
      body?: string;
      link?: string;
    })
  | (Base & { type: "html"; html: string; height?: number });

const MAX_POINTS = 200;
const MAX_SERIES = 6;
const text = (value: unknown, max = 300): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim().slice(0, max) : undefined;
const httpUrl = (value: unknown): string | undefined => {
  const candidate = text(value, 2048);
  if (!candidate) return undefined;
  try {
    return ["http:", "https:"].includes(new URL(candidate).protocol) ? candidate : undefined;
  } catch {
    return undefined;
  }
};
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

function points(value: unknown): VisualizePoint[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, MAX_POINTS).flatMap((item, index) => {
    if (typeof item === "number" && Number.isFinite(item))
      return [{ label: String(index + 1), value: item }];
    const row = record(item);
    const number = Number(row.value ?? row.y);
    const label = text(row.label ?? row.x ?? row.name, 80) ?? String(index + 1);
    return Number.isFinite(number) ? [{ label, value: number }] : [];
  });
}

function series(input: Record<string, unknown>): VisualizeSeries[] {
  if (Array.isArray(input.series))
    return input.series.slice(0, MAX_SERIES).flatMap((item, index) => {
      const row = record(item);
      const parsed = points(row.points ?? row.data);
      return parsed.length
        ? [{ name: text(row.name, 80) ?? `Series ${index + 1}`, points: parsed }]
        : [];
    });
  const parsed = points(input.data);
  return parsed.length ? [{ name: text(input.title, 80) ?? "Value", points: parsed }] : [];
}

function sources(value: unknown): VisualizeSource[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 20).flatMap((item) => {
    const row = typeof item === "string" ? { url: item } : record(item);
    const url = httpUrl(row.url);
    return url ? [{ url, title: text(row.title, 160) ?? new URL(url).hostname }] : [];
  });
}

/** {key: value} when the value is set, else nothing: optional fields stay absent. */
const opt = <K extends string, V>(key: K, value: V | undefined): Partial<Record<K, V>> =>
  value === undefined ? {} : ({ [key]: value } as Record<K, V>);

type Parsed = VisualizeSpec | { error: string };

function parseChart(
  input: Record<string, unknown>,
  base: Base,
  type: "bar" | "line" | "pie",
): Parsed {
  const parsed = series(input);
  if (!parsed.length) return { error: "This chart has no numeric data." };
  return {
    ...base,
    type,
    series: type === "pie" ? parsed.slice(0, 1) : parsed,
    ...opt("unit", text(input.unit, 12)),
  };
}

function fields(value: unknown): VisualizeField[] {
  return (Array.isArray(value) ? value : []).slice(0, 24).flatMap((item) => {
    const row = record(item);
    const label = text(row.label, 80);
    const shown = typeof row.value === "number" ? String(row.value) : text(row.value, 300);
    return label && shown ? [{ label, value: shown }] : [];
  });
}

function parseCard(input: Record<string, unknown>, base: Base): Parsed {
  return {
    ...base,
    type: "card",
    fields: fields(input.fields),
    ...opt("subtitle", text(input.subtitle, 200)),
    ...opt("image", httpUrl(input.image)),
    ...opt("body", text(input.body, 4000)),
    ...opt("link", httpUrl(input.link)),
  };
}

function parseHtml(input: Record<string, unknown>, base: Base): Parsed {
  const html = typeof input.html === "string" ? input.html.slice(0, 200_000) : "";
  if (!html.trim()) return { error: "This HTML frame is empty." };
  const height = Number(input.height);
  return {
    ...base,
    type: "html",
    html,
    ...opt("height", Number.isFinite(height) ? Math.max(80, Math.min(1200, height)) : undefined),
  };
}

/** The spec, or an error that says what is wrong (shown in place of the block). */
export function parseVisualize(source: string): Parsed {
  let input: Record<string, unknown>;
  try {
    input = record(JSON.parse(source));
  } catch {
    return { error: "This visualize block is not valid JSON." };
  }
  const base: Base = {
    ...opt("title", text(input.title, 160)),
    ...opt("caption", text(input.caption, 600)),
    sources: sources(input.sources),
  };
  const type = input.type;
  if (type === "bar" || type === "line" || type === "pie") return parseChart(input, base, type);
  if (type === "card") return parseCard(input, base);
  if (type === "html") return parseHtml(input, base);
  return { error: "visualize type must be bar, line, pie, card or html." };
}

/** Text split at citation markers [1], [2]: strings and source numbers (1-based) in order. */
export function citationParts(value: string, count: number): (string | number)[] {
  const parts: (string | number)[] = [];
  let last = 0;
  for (const match of value.matchAll(/\[(\d{1,2})\]/g)) {
    const index = Number(match[1]);
    if (index < 1 || index > count) continue;
    if (match.index > last) parts.push(value.slice(last, match.index));
    parts.push(index);
    last = match.index + match[0].length;
  }
  if (last < value.length) parts.push(value.slice(last));
  return parts;
}

/** Axis bounds and a few round ticks for values. */
export function niceScale(values: number[]): { min: number; max: number; ticks: number[] } {
  const low = Math.min(0, ...values);
  const high = Math.max(0, ...values);
  const span = high - low || 1;
  const step = 10 ** Math.floor(Math.log10(span / 4));
  const unit =
    [1, 2, 5, 10].map((factor) => factor * step).find((size) => span / size <= 5) ?? step * 10;
  const min = Math.floor(low / unit) * unit;
  const max = Math.ceil(high / unit) * unit || unit;
  const ticks: number[] = [];
  for (let tick = min; tick <= max + unit / 2; tick += unit)
    ticks.push(Number(tick.toPrecision(12)));
  return { min, max, ticks };
}

/** The static frame's CSP: inline styles and data: images, no scripts, no network. */
export const FRAME_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:";
