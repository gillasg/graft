// The engine's build parts, for extensions that build the engine in: the define for the
// service-worker build (the boost engine, and the built-in page reads the vault-fill lock lets
// through, as the code runtime's compiled files spell them) and the boost content script. See
// native-browser-boosts.ts and trusted-page-reads.ts.
import { boostEngineDefine as boostDefine, writeBoostContent } from "site-boosts/embed-build";

export { writeBoostContent };

export async function boostEngineDefine() {
  const { trustedReadSources } = await import("./dist/trusted-page-reads.js");
  return {
    ...(await boostDefine()),
    __GRAFT_TRUSTED_READS__: JSON.stringify(trustedReadSources()),
  };
}
