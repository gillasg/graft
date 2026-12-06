// A fixture that allows the first 5 calls as the pacer's burst, then 429s when more than 2 of
// the later calls arrive in any 1s. The burst itself is exempt: it happens in the first
// milliseconds, so counting it in a later window would reject the burst the pacer promises.
// 200 paced rows must see zero 429s. Not run by the implementer.
//
// The 200 rows are dealt across three files (67 + 67 + 66) so CI shards run the same long paced
// export side by side instead of one file setting a two-minute floor. Every slice uses the same
// fixture and the same assertions as the single 200-row run; together they cover all 200 rows.
import assert from "node:assert/strict";
import { exportPaced, resetPace, setPaceJitter } from "../../packages/site-mapper/dist/pace.js";

const BURST = 5;

export async function pacedExportSlice(site, rowCount) {
  resetPace();
  setPaceJitter(() => 1);
  const seen = [];
  let limited = 0;
  const rows = Array.from({ length: rowCount }, (_, index) => index);
  const result = await exportPaced(site, rows, async () => {
    const at = Date.now();
    seen.push(at);
    if (seen.length > BURST) {
      const recent = seen.slice(BURST).filter((time) => at - time < 1000);
      if (recent.length > 2) {
        limited += 1;
        throw Object.assign(new Error("429"), { status: 429 });
      }
    }
    return at;
  });
  assert.equal(result.rows.length, rowCount);
  assert.match(result.note, new RegExp(`\\[pace\\] ${rowCount} calls`));
  return limited;
}
