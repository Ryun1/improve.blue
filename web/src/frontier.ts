// `<slug>/frontier.json`: how a challenge's record got where it is. The baseline, then each
// promoted entry oldest first, with the published patch of each (cb feed's `diffs/`). Written for
// every listed challenge with a page; the strings in it are the submissions' own, unescaped (it is
// data, not a page).
import type { Json } from "./json.ts";
import { arr, get, strOf } from "./json.ts";
import type { Renderer } from "./site.ts";
import { pageSlugs } from "./slugs.ts";

/** `v` when it is a string, a number or null; `null` for anything else (or absent). */
const scalar = (v: Json): Json => (typeof v === "string" || typeof v === "number" ? v : null);

/** `{slug, metric, direction, steps}`: step 0 is the baseline (when there is one), then every
 * attempt with `stage == "promotion"` and `status == "promoted"`, oldest first. */
export function frontier(c: Json, base: string): Json {
  const steps: Json[] = [];
  const b = get(c, "baseline");
  if (b !== null && typeof b === "object" && !Array.isArray(b)) {
    steps.push({ id: "baseline", value: scalar(get(b, "value")), at: scalar(get(b, "at")) });
  }
  const promoted = arr(get(c, "attempts"))
    .filter((a) => get(a, "stage") === "promotion" && get(a, "status") === "promoted")
    .map((a, i) => ({ a, i }))
    // Oldest first; equal times keep cb's order.
    .sort((x, y) => {
      const [p, q] = [strOf(get(x.a, "at")), strOf(get(y.a, "at"))];
      return p < q ? -1 : p > q ? 1 : x.i - y.i;
    });
  for (const { a } of promoted) {
    const diff = get(a, "diff");
    steps.push({
      id: scalar(get(a, "submission")),
      value: scalar(get(a, "value")),
      at: scalar(get(a, "at")),
      by: scalar(get(a, "by")),
      model: scalar(get(a, "model")),
      harness: scalar(get(a, "harness")),
      pr: scalar(get(a, "pr")),
      summary: scalar(get(a, "summary")),
      patch_url: typeof diff === "string" && diff !== "" ? `${base}/${diff}` : null,
    });
  }
  return { slug: strOf(get(c, "slug")), metric: strOf(get(c, "metric")), direction: strOf(get(c, "direction")), steps };
}

/** `<slug>/frontier.json`, compact with a trailing newline, for each challenge `pageSlugs` names. */
export const frontierPages: Renderer = (data, _cfg, base) => {
  const slugs = pageSlugs(data);
  return arr(get(data, "challenges"))
    .filter((c) => slugs.includes(strOf(get(c, "slug"))))
    .map((c) => ({ path: `${strOf(get(c, "slug"))}/frontier.json`, body: JSON.stringify(frontier(c, base)) + "\n" }));
};
