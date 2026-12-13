// The export step the Site workflow runs between `cb feed` and `web/build.ts`:
// `node web/export.ts --data DIR --root CHALLENGES --cb PATH --base-url URL --commit SHA`.
// For each listed challenge with a record it writes `<slug>/record.tar.gz`, `record.patch`,
// `record/<basename>` and `record.json` (see src/export.ts). A challenge that fails is skipped
// with a `web: warning: export <slug>: …` line; only unusable flags or challenges.json print
// `web: <message>` and exit 1.
import { parseArgs } from "node:util";
import { baseUrl } from "./src/config-rules.ts";
import { exportAll } from "./src/export.ts";

try {
  const { values } = parseArgs({
    options: {
      data: { type: "string" },
      root: { type: "string" },
      cb: { type: "string" },
      "base-url": { type: "string" },
      commit: { type: "string" },
    },
    strict: true,
  });
  for (const k of ["data", "root", "cb", "base-url", "commit"] as const) {
    if (values[k] === undefined) throw new Error(`missing --${k}`);
  }
  const base = baseUrl(values["base-url"]!);
  if (!base.ok) throw new Error(base.error);
  if (!/^[0-9a-f]{40}$/.test(values.commit!)) throw new Error("--commit must be 40 lowercase hex digits");
  exportAll({ data: values.data!, root: values.root!, cb: values.cb!, base: base.value, commit: values.commit! });
} catch (e) {
  console.error(`web: ${(e as Error).message}`);
  process.exit(1);
}
