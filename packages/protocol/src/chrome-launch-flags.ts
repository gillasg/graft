// The one list of Chrome launch flags Graft asks for. Setup, the launchers, `graft doctor` and the
// side panel's notice all read it, so they never drift. None is a stealth tell: no --test-type,
// no --no-sandbox, no fingerprint flags. All are optional; a normal Chrome launch runs every tool.

export const CHROME_FEATURE_FLAG = "CalculateNativeWinOcclusion";

export type ChromePlatform = "darwin" | "win32" | "linux";

export interface ChromeLaunchFlag {
  flag: string;
  purpose: string;
  /** Plain words for the side panel: "working on chrome:// pages", not "lets Graft work on…". */
  summary: string;
  /** Only this platform needs the flag: the Windows occlusion flag means nothing on macOS or Linux. */
  windowsOnly?: boolean;
}

export const CHROME_LAUNCH_FLAGS: readonly ChromeLaunchFlag[] = [
  {
    flag: "--extensions-on-chrome-urls",
    purpose: "lets Graft work on chrome:// pages",
    summary: "working on chrome:// pages",
  },
  {
    flag: "--silent-debugger-extension-api",
    purpose: "hides Chrome's debugger bar while Graft drives a page",
    summary: "the debugger bar out of the way",
  },
  {
    flag: "--disable-renderer-backgrounding",
    purpose: "keeps background tabs at full speed",
    summary: "background tabs at full speed",
  },
  {
    flag: "--disable-background-timer-throttling",
    purpose: "keeps timers in background tabs on time",
    summary: "background timers on time",
  },
  {
    flag: "--disable-backgrounding-occluded-windows",
    purpose: "keeps covered windows running",
    summary: "covered windows still running",
  },
  {
    flag: `--disable-features=${CHROME_FEATURE_FLAG}`,
    purpose: "stops Windows from pausing windows it thinks are hidden",
    summary: "Windows pausing windows it thinks are hidden",
    windowsOnly: true,
  },
];

export const CHROME_FLAGS: readonly string[] = CHROME_LAUNCH_FLAGS.map((item) => item.flag);

export function chromePlatform(platform: string): ChromePlatform {
  if (/^darwin$|mac/i.test(platform)) return "darwin";
  if (/^win32$|win/i.test(platform)) return "win32";
  return "linux";
}

/** The flags that mean something on this OS: the Windows occlusion flag never shows on macOS or Linux. */
export function chromeFlagsFor(platform: string): readonly string[] {
  const os = chromePlatform(platform);
  return CHROME_LAUNCH_FLAGS.filter((item) => !item.windowsOnly || os === "win32").map(
    (item) => item.flag,
  );
}

const FEATURES = "--disable-features=";

function featureList(arg: string): string[] {
  return arg.slice(FEATURES.length).split(",").filter(Boolean);
}

/**
 * Adds every flag the args lack, keeping the user's own. `--disable-features=` lists merge into
 * one (`Foo` becomes `Foo,CalculateNativeWinOcclusion`), never a second copy.
 */
export function mergeChromeFlags(
  args: readonly string[],
  flags: readonly string[] = CHROME_FLAGS,
): string[] {
  const out: string[] = [];
  const features: string[] = [];
  let featureAt = -1;
  for (const arg of [...args, ...flags]) {
    if (!arg.startsWith(FEATURES)) {
      if (arg && !out.includes(arg)) out.push(arg);
      continue;
    }
    if (featureAt < 0) featureAt = out.push("") - 1;
    for (const feature of featureList(arg)) if (!features.includes(feature)) features.push(feature);
  }
  if (featureAt >= 0) out[featureAt] = FEATURES + features.join(",");
  return out;
}

function hasFlag(command: string, flag: string): boolean {
  const args = command.split(/\s+/);
  if (!flag.startsWith(FEATURES)) return args.includes(flag);
  const wanted = featureList(flag);
  const have = args.filter((arg) => arg.startsWith(FEATURES)).flatMap(featureList);
  return wanted.every((feature) => have.includes(feature));
}

/** The flags no Chrome command line carries; with no Chrome running, every flag is missing. */
export function missingChromeFlags(
  commandLines: readonly string[],
  flags: readonly string[] = CHROME_FLAGS,
): string[] {
  return flags.filter((flag) => !commandLines.some((command) => hasFlag(command, flag)));
}

export interface ChromeLaunchArgv {
  command: string;
  args: string[];
}

/**
 * The launch itself, as an argv pair a caller can spawn without a shell: macOS opens the app by
 * name with `--args`, Windows and Linux run the Chrome binary directly. Flags are merged through
 * mergeChromeFlags first, so a caller passing its own args never duplicates one (and the
 * `--disable-features=` list folds into one). This is the logic behind the copyable command:
 * quit Chrome first, then launch it this way and every flag, the silent debugger flag included,
 * is on the new process's command line.
 */
export function chromeLaunchArgv(
  platform: string,
  flags: readonly string[] = chromeFlagsFor(platform),
): ChromeLaunchArgv {
  const merged = mergeChromeFlags([], flags);
  const os = chromePlatform(platform);
  if (os === "darwin")
    return { command: "open", args: ["-na", "Google Chrome", "--args", ...merged] };
  if (os === "win32") return { command: "chrome.exe", args: merged };
  return { command: "google-chrome", args: merged };
}

/** The copy-pasteable command that relaunches Chrome with this platform's flags. Quit Chrome first. */
export function chromeRelaunchCommand(
  platform: string,
  flags: readonly string[] = chromeFlagsFor(platform),
): string {
  const os = chromePlatform(platform);
  const { command, args } = chromeLaunchArgv(platform, flags);
  if (os === "darwin") return `open -na "Google Chrome" --args ${args.slice(3).join(" ")}`;
  if (os === "win32")
    return `Start-Process ${command} -ArgumentList ${args.map((flag) => `'${flag}'`).join(",")}`;
  return `${command} ${args.join(" ")}`;
}

export function chromeFlagPurpose(flag: string): string {
  return CHROME_LAUNCH_FLAGS.find((item) => item.flag === flag)?.purpose ?? flag;
}

/** Plain words for one flag, for the side panel's one-line notice. */
export function chromeFlagSummary(flag: string): string {
  return CHROME_LAUNCH_FLAGS.find((item) => item.flag === flag)?.summary ?? flag;
}
