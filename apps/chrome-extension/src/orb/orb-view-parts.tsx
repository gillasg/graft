import { useEffect, useState, type ReactElement } from "react";
import { instantChips, type InstantAction } from "./orb-instant.js";

// The cursor box's quiet parts: the `/` palette (Developer options), Teach's pill, the dot wave and
// the answer's inline Copy icon. Neutral greys on one dark material; the only colour Graft ever
// adds on the page is the ochre `I'm done` of a hand-off.

export interface PaletteVerb {
  verb: "teach" | "watch" | "fill";
  label: string;
  hint: string;
}

/** Exactly three verbs: things Graft does. Going to the panel is the fixed ⌘↵ footer instead. */
export const PALETTE: readonly PaletteVerb[] = [
  { verb: "teach", label: "/teach", hint: "Show Graft how this site works" },
  { verb: "watch", label: "/watch", hint: "Tell me when something changes" },
  { verb: "fill", label: "/fill", hint: "Fill this form from my details" },
];

/** The verbs a draft like `/wa` matches; none unless the draft is a bare `/word`. */
export function paletteMatches(draft: string): PaletteVerb[] {
  if (!/^\/[a-z]*$/i.test(draft)) return [];
  const word = draft.slice(1).toLowerCase();
  return PALETTE.filter((item) => item.verb.startsWith(word));
}

/** What a verb puts in the field; Teach acts instead of prefilling. */
export function verbPrefill(verb: PaletteVerb["verb"]): string {
  if (verb === "watch") return "Tell me when ";
  if (verb === "fill") return "Fill this form from my details";
  return "";
}

export function Palette({
  draft,
  selected,
  onPick,
}: {
  draft: string;
  selected: number;
  onPick(verb: PaletteVerb["verb"]): void;
}): ReactElement | null {
  const items = paletteMatches(draft);
  if (!items.length) return null;
  return (
    <div className="isl-palette">
      <ul role="listbox" aria-label="Commands">
        {items.map((item, index) => (
          <li
            key={item.verb}
            role="option"
            aria-selected={index === selected}
            onMouseDown={(event) => {
              event.preventDefault();
              onPick(item.verb);
            }}
          >
            <span className="isl-palette-verb">{item.label}</span>
            <span className="isl-palette-hint">{item.hint}</span>
          </li>
        ))}
      </ul>
      <p className="isl-palette-foot">
        <kbd>⌘↵</kbd> Open in Side Panel
      </p>
    </div>
  );
}

/** `Teaching`, `Teaching · 3 APIs`: what Teach has picked up so far, singular for 1. */
export function teachingLabel(found: number): string {
  if (found <= 0) return "Teaching";
  return `Teaching · ${found} ${found === 1 ? "API" : "APIs"}`;
}

/** `Learned 4 APIs on example.com`, after Done. */
export function learnedLine(found: number, host: string): string {
  const apis = `${found} ${found === 1 ? "API" : "APIs"}`;
  return host ? `Learned ${apis} on ${host}` : `Learned ${apis}`;
}

/** Teach as a bottom-centre whisper pill: the page under it stays fully usable. */
export function TeachPill({ found, onDone }: { found: number; onDone(): void }): ReactElement {
  return (
    <div className="isl-teach-pill ink-wet" role="status">
      <span className="isl-teach-label">{teachingLabel(found)}</span>
      <button type="button" className="isl-teach-done" onClick={onDone}>
        Done
      </button>
      <button
        type="button"
        className="icon"
        aria-label="Stop teaching"
        title="Stop teaching"
        onClick={onDone}
      >
        <Icon d="M4.5 4.5l7 7M11.5 4.5l-7 7" />
      </button>
    </div>
  );
}

/** The 2×2 micro-dot constellation: calm graduated dots at rest, a sequential wave while working. */
export function InkDots({ live = false }: { live?: boolean }): ReactElement {
  return (
    <span className="ink-dots" data-live={String(live)} aria-hidden="true">
      <i />
      <i />
      <i />
      <i />
    </span>
  );
}

export interface RunTab {
  tabId: number;
  title: string;
  host: string;
  favIconUrl?: string;
}

/**
 * Tabs the run opened and left open in the background, as quiet pills under the answer. One
 * click switches to that tab; the tab the user is on was never touched.
 */
export function RunTabPills({
  tabs,
  onJump,
}: {
  tabs: readonly RunTab[];
  onJump(tabId: number): void;
}): ReactElement | null {
  if (!tabs.length) return null;
  return (
    <ul className="isl-run-tabs" aria-label="Opened in the background">
      {tabs.map((tab) => (
        <li key={tab.tabId}>
          <button type="button" title={tab.title || tab.host} onClick={() => onJump(tab.tabId)}>
            {tab.favIconUrl && /^https?:/.test(tab.favIconUrl) ? (
              <img src={tab.favIconUrl} alt="" referrerPolicy="no-referrer" />
            ) : (
              <i aria-hidden="true" />
            )}
            <span>{tab.title || tab.host}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Quiet ↑; a bone pill with an obsidian arrow once there is something to send. */
export function SendButton({
  ready,
  disabled,
  onSend,
}: {
  ready: boolean;
  disabled: boolean;
  onSend(): void;
}): ReactElement {
  return (
    <button
      type="button"
      className="isl-send"
      data-ready={String(ready)}
      title="Send"
      aria-label="Send"
      disabled={disabled}
      onClick={onSend}
    >
      <Icon d="M8 12.5v-9M4.5 7 8 3.5 11.5 7" />
    </button>
  );
}

/** Hover-only inline Copy icon right after the last character of the answer. */
export function InlineCopyButton({ onCopy }: { onCopy(): void }): ReactElement {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return undefined;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const label = copied ? "Copied" : "Copy";
  return (
    <span className="isl-copy-anchor">
      <button
        type="button"
        className="icon isl-copy"
        aria-label={label}
        title={label}
        onClick={() => {
          onCopy();
          setCopied(true);
        }}
      >
        <Icon d={copied ? "M3.5 8.5 6.5 11.5 12.5 5" : "M5.5 5.5V3.5h7v7h-2M3.5 5.5h7v7h-7z"} />
      </button>
    </span>
  );
}

export interface OrbTargetChip {
  label: string;
  title: string;
  kind?: "text" | "code" | "image";
}

export { instantChips, type InstantAction, type InstantChip } from "./orb-instant.js";

export function InstantChips({
  kind,
  onPick,
}: {
  kind: OrbTargetChip["kind"];
  onPick(action: InstantAction): void;
}): ReactElement {
  return (
    <div className="isl-instant" role="group" aria-label="Selection actions">
      {instantChips(kind).map((chip) => (
        <button
          key={chip.action}
          type="button"
          className="isl-instant-chip"
          onMouseDown={(event) => {
            event.preventDefault();
            onPick(chip.action);
          }}
        >
          {chip.label}
        </button>
      ))}
    </div>
  );
}

export function TargetChip({
  target,
  onRemove,
  onHover,
}: {
  target: OrbTargetChip;
  onRemove(): void;
  onHover(on: boolean): void;
}): ReactElement {
  return (
    <span
      className="isl-chip isl-target"
      title={target.title}
      onMouseEnter={() => onHover(true)}
      onMouseLeave={() => onHover(false)}
    >
      <span className="isl-chip-label">{target.label}</span>
      <button
        type="button"
        className="isl-chip-x"
        aria-label={`Remove ${target.label}`}
        onClick={onRemove}
      >
        ×
      </button>
    </span>
  );
}

function Icon({ d }: { d: string }): ReactElement {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path
        d={d}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
