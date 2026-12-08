import { useState, type ReactElement, type ReactNode } from "react";
import {
  citationParts,
  niceScale,
  FRAME_CSP,
  parseVisualize,
  type VisualizeSource,
  type VisualizeSpec,
} from "./visualize-spec.js";

// A ```visualize block drawn in the answer: SVG charts with hover values, a structured card, or
// a static HTML frame. Nothing in the block runs code: charts and cards are plain React, and the
// HTML frame is an empty-sandbox srcdoc (no scripts, opaque origin) with a no-network CSP.

const W = 480;
const H = 220;
const PAD = { left: 44, right: 12, top: 12, bottom: 36 };
const color = (index: number): string => `var(--graft-chart-${(index % 6) + 1})`;
const format = (value: number, unit = ""): string =>
  `${Math.abs(value) >= 1000 ? value.toLocaleString() : Number(value.toPrecision(4))}${unit}`;

export function VisualizeBlock({ source }: { source: string }): ReactElement {
  const spec = parseVisualize(source);
  if ("error" in spec)
    return (
      <div className="visualize-block visualize-error" role="note">
        {spec.error}
      </div>
    );
  return (
    <figure className={`visualize-block visualize-${spec.type}`}>
      {spec.title && spec.type !== "card" && <figcaption>{spec.title}</figcaption>}
      <VisualizeBody spec={spec} />
      {spec.caption && (
        <p className="visualize-caption">
          <Cited text={spec.caption} sources={spec.sources} />
        </p>
      )}
      <SourceList sources={spec.sources} />
    </figure>
  );
}

function VisualizeBody({ spec }: { spec: VisualizeSpec }): ReactElement {
  if (spec.type === "card") return <Card spec={spec} />;
  if (spec.type === "html") return <HtmlFrame html={spec.html} height={spec.height} />;
  if (spec.type === "pie") return <Pie spec={spec} />;
  return <XYChart spec={spec} />;
}

function Cited({ text, sources }: { text: string; sources: VisualizeSource[] }): ReactElement {
  return (
    <>
      {citationParts(text, sources.length).map((part, index) => {
        const source = typeof part === "number" ? sources[part - 1] : undefined;
        return source ? (
          <sup key={index} className="visualize-cite">
            <a href={source.url} target="_blank" rel="noreferrer" title={source.title}>
              {part}
            </a>
          </sup>
        ) : (
          <span key={index}>{part}</span>
        );
      })}
    </>
  );
}

function SourceList({ sources }: { sources: VisualizeSource[] }): ReactElement | null {
  if (!sources.length) return null;
  return (
    <ol className="visualize-sources">
      {sources.map((source, index) => (
        <li key={index}>
          <a href={source.url} target="_blank" rel="noreferrer">
            {source.title}
          </a>
        </li>
      ))}
    </ol>
  );
}

type Chart = Extract<VisualizeSpec, { type: "bar" | "line" | "pie" }>;

function XYChart({ spec }: { spec: Chart }): ReactElement {
  const [hover, setHover] = useState<{ series: number; point: number } | null>(null);
  const labels = (spec.series[0]?.points ?? []).map((point) => point.label);
  const scale = niceScale(spec.series.flatMap((item) => item.points.map((point) => point.value)));
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const y = (value: number): number =>
    PAD.top + plotH - ((value - scale.min) / (scale.max - scale.min || 1)) * plotH;
  const band = plotW / Math.max(1, labels.length);
  const x = (index: number): number => PAD.left + band * index + band / 2;
  const every = Math.max(1, Math.ceil(labels.length / 8));
  return (
    <div className="visualize-chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={spec.title ?? `${spec.type} chart`}>
        {scale.ticks.map((tick) => (
          <g key={tick} className="visualize-grid">
            <line x1={PAD.left} x2={W - PAD.right} y1={y(tick)} y2={y(tick)} />
            <text x={PAD.left - 6} y={y(tick) + 4} textAnchor="end">
              {format(tick)}
            </text>
          </g>
        ))}
        {labels.map((label, index) =>
          index % every ? null : (
            <text
              key={index}
              className="visualize-axis"
              x={x(index)}
              y={H - 14}
              textAnchor="middle"
            >
              {label.length > 10 ? `${label.slice(0, 9)}…` : label}
            </text>
          ),
        )}
        <SeriesMarks spec={spec} geometry={{ x, y, band }} hover={hover} setHover={setHover} />
      </svg>
      <Readout spec={spec} hover={hover} />
    </div>
  );
}

type Hover = { series: number; point: number } | null;

interface MarksProps {
  spec: Chart;
  geometry: { x: (index: number) => number; y: (value: number) => number; band: number };
  hover: Hover;
  setHover: (value: Hover) => void;
}

function SeriesMarks({ spec, geometry, hover, setHover }: MarksProps): ReactElement {
  const { x, y, band } = geometry;
  return (
    <g onMouseLeave={() => setHover(null)}>
      {spec.series.map((item, seriesIndex) =>
        spec.type === "bar" ? (
          item.points.map((point, index) => {
            const width = (band * 0.8) / spec.series.length;
            const left = PAD.left + band * index + band * 0.1 + width * seriesIndex;
            const top = Math.min(y(point.value), y(0));
            return (
              <rect
                key={`${seriesIndex}-${index}`}
                x={left}
                y={top}
                width={Math.max(1, width - 1)}
                height={Math.max(1, Math.abs(y(point.value) - y(0)))}
                fill={color(seriesIndex)}
                opacity={
                  hover && (hover.point !== index || hover.series !== seriesIndex) ? 0.55 : 1
                }
                onMouseEnter={() => setHover({ series: seriesIndex, point: index })}
                onMouseLeave={() => setHover(null)}
              />
            );
          })
        ) : (
          <g key={seriesIndex}>
            <polyline
              fill="none"
              stroke={color(seriesIndex)}
              strokeWidth={2}
              points={item.points.map((point, index) => `${x(index)},${y(point.value)}`).join(" ")}
            />
            {item.points.map((point, index) => (
              <circle
                key={index}
                cx={x(index)}
                cy={y(point.value)}
                r={hover?.series === seriesIndex && hover.point === index ? 5 : 3}
                fill={color(seriesIndex)}
                onMouseEnter={() => setHover({ series: seriesIndex, point: index })}
                onMouseLeave={() => setHover(null)}
              />
            ))}
          </g>
        ),
      )}
    </g>
  );
}

function Readout({
  spec,
  hover,
}: {
  spec: Chart;
  hover: { series: number; point: number } | null;
}): ReactElement {
  const series = hover ? spec.series[hover.series] : undefined;
  const active = hover ? series?.points[hover.point] : undefined;
  return (
    <div className="visualize-readout" aria-live="polite">
      {series && active
        ? `${series.name} · ${active.label}: ${format(active.value, spec.unit)}`
        : spec.series.length > 1
          ? spec.series.map((item, index) => (
              <span key={index} className="visualize-key">
                <i style={{ background: color(index) }} /> {item.name}
              </span>
            ))
          : " "}
    </div>
  );
}

function Pie({ spec }: { spec: Chart }): ReactElement {
  const [hover, setHover] = useState<number | null>(null);
  const points = (spec.series[0]?.points ?? []).filter((point) => point.value > 0);
  const total = points.reduce((sum, point) => sum + point.value, 0) || 1;
  let angle = -Math.PI / 2;
  const arcs = points.map((point, index) => {
    const start = angle;
    angle += (point.value / total) * Math.PI * 2;
    const end = angle;
    const large = end - start > Math.PI ? 1 : 0;
    const at = (a: number, r: number): string =>
      `${100 + r * Math.cos(a)},${100 + r * Math.sin(a)}`;
    const d =
      points.length === 1
        ? "M100,10 A90,90 0 1 1 99.99,10 L100,55 A45,45 0 1 0 100.01,55 Z"
        : `M${at(start, 90)} A90,90 0 ${large} 1 ${at(end, 90)} L${at(end, 45)} A45,45 0 ${large} 0 ${at(start, 45)} Z`;
    return { d, index };
  });
  const active = hover === null ? undefined : points[hover];
  return (
    <div className="visualize-chart visualize-pie-wrap">
      <svg viewBox="0 0 200 200" role="img" aria-label={spec.title ?? "pie chart"}>
        {arcs.map((arc) => (
          <path
            key={arc.index}
            d={arc.d}
            fill={color(arc.index)}
            opacity={hover !== null && hover !== arc.index ? 0.55 : 1}
            onMouseEnter={() => setHover(arc.index)}
            onMouseLeave={() => setHover(null)}
          />
        ))}
        <text x="100" y="105" textAnchor="middle" className="visualize-pie-center">
          {active ? `${Math.round((active.value / total) * 100)}%` : format(total, spec.unit)}
        </text>
      </svg>
      <ul className="visualize-legend">
        {points.map((point, index) => (
          <li key={index} onMouseEnter={() => setHover(index)} onMouseLeave={() => setHover(null)}>
            <i style={{ background: color(index) }} /> {point.label}
            <span>{format(point.value, spec.unit)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Card({ spec }: { spec: Extract<VisualizeSpec, { type: "card" }> }): ReactElement {
  const title: ReactNode = spec.link ? (
    <a href={spec.link} target="_blank" rel="noreferrer">
      {spec.title}
    </a>
  ) : (
    spec.title
  );
  return (
    <div className="visualize-card">
      {spec.image && <img src={spec.image} alt="" loading="lazy" referrerPolicy="no-referrer" />}
      <div>
        {spec.title && <h4>{title}</h4>}
        {spec.subtitle && <p className="visualize-subtitle">{spec.subtitle}</p>}
        {spec.fields.length > 0 && (
          <dl>
            {spec.fields.map((field, index) => (
              <div key={index}>
                <dt>{field.label}</dt>
                <dd>
                  <Cited text={field.value} sources={spec.sources} />
                </dd>
              </div>
            ))}
          </dl>
        )}
        {spec.body && (
          <p>
            <Cited text={spec.body} sources={spec.sources} />
          </p>
        )}
      </div>
    </div>
  );
}

function HtmlFrame({ html, height }: { html: string; height?: number | undefined }): ReactElement {
  // Static markup only: an empty sandbox gives the frame an opaque origin with no scripts,
  // forms or popups, and the CSP below blocks every network request (images must be data: URLs).
  const doc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="${FRAME_CSP}"><meta charset="utf-8"><style>body{margin:0;font:13px/1.5 system-ui,sans-serif;color-scheme:light dark}</style>${html}`;
  return (
    <iframe
      className="visualize-frame"
      srcDoc={doc}
      sandbox=""
      referrerPolicy="no-referrer"
      title="Visualization"
      style={{ height: height ?? 240 }}
    />
  );
}
