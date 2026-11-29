import type { ReactElement } from "react";

// "Waiting on you": every hand-off in this browser where an agent, a routine or a scheduled sweep
// is paused on the user (a sign-in, a check, a go-ahead). Quiet type on the AMOLED void; ochre is
// only on the one control that needs a hand (Open). Done finishes it from here, as the tab's own
// card does, and the waiting run resumes.

export interface WaitingItem {
  tabId: number;
  message: string;
  /** The page's site, for the row's second line. */
  site: string;
  startedAt: number;
  kind?: string;
}

export interface WaitingProps {
  waiting: readonly WaitingItem[];
  onOpen(tabId: number): void;
  onDone(tabId: number): void;
}

function age(startedAt: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - startedAt) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export function WaitingOnYou(props: WaitingProps & { now?: number }): ReactElement | null {
  if (!props.waiting.length) return null;
  const now = props.now ?? Date.now();
  return (
    <section id="panel-waiting" className="panel-waiting" aria-label="Waiting on you">
      <h2 className="panel-waiting-title">
        Waiting on you <span className="panel-waiting-count">{props.waiting.length}</span>
      </h2>
      {props.waiting.map((item) => (
        <div key={item.tabId} className="panel-waiting-row" data-tab-id={item.tabId}>
          <div className="panel-waiting-text">
            <span className="panel-waiting-message">{item.message || "Please take over"}</span>
            <span className="panel-waiting-meta">
              {item.site} · {age(item.startedAt, now)}
            </span>
          </div>
          <button
            type="button"
            className="panel-waiting-open"
            onClick={() => props.onOpen(item.tabId)}
          >
            Open
          </button>
          <button
            type="button"
            className="panel-waiting-done"
            onClick={() => props.onDone(item.tabId)}
          >
            Done
          </button>
        </div>
      ))}
    </section>
  );
}
