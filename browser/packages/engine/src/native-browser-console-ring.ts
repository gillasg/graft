// A tab's console as a rolling ring: the last CONSOLE_RING lines and uncaught errors, oldest
// dropped first, each line cut to 1,000 characters and stamped with its time.

export const CONSOLE_RING = 1000;
const LINE_CAP = 1000;

export interface ConsoleEntry {
  level: string;
  text: string;
  at: number;
}

export function pushConsole(ring: ConsoleEntry[], level: string, text: string, at = Date.now()) {
  ring.push({ level, text: text.slice(0, LINE_CAP), at });
  if (ring.length > CONSOLE_RING) ring.splice(0, ring.length - CONSOLE_RING);
}
