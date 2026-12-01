import { homedir } from "node:os";
import { join } from "node:path";

// Where Graft and site-to-api keep their data, matching each platform's own convention.

export function graftDataDir(env = process.env, platform = process.platform, home = homedir()) {
  if (env.GRAFT_DATA_DIR) return env.GRAFT_DATA_DIR;
  if (platform === "darwin") return join(home, "Library", "Application Support", "Graft", "data");
  return join(env.XDG_DATA_HOME || join(home, ".local", "share"), "graft", "data");
}

export function siteToApiHome(env = process.env) {
  return env.SITE_TO_API_HOME || join(homedir(), ".site-to-api");
}

export function siteDir(host, env = process.env) {
  return join(siteToApiHome(env), "sites", host);
}
