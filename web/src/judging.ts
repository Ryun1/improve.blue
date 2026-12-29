// How an entry is judged, in cb's own fixed words (cb 0.6.5 pages/judging.rs).
import { get, arr, strOf, asU64, type Json } from "./json.ts";
import { text, untrustedPlain, type Html } from "./html.ts";
import { bytesText } from "./num.ts";
import { rustTrim } from "./text.ts";

/** The step that runs twice on main; inputs that are not salted have no seeds to draw. */
export const FRESH_SEEDS = "On main, two independent runs with fresh seeds score it against the current record.";
/** `FRESH_SEEDS` for inputs that are not salted. */
export const FIXED_INPUTS = "On main, two independent runs score it against the current record, on the same fixed inputs.";

/** The steps from a pull request to a record. */
const PATCH_STEPS: readonly string[] = [
  "The gate checks the pull request adds one patch file and nothing else.",
  "CI applies it to the frozen baseline and scores it once: a claim.",
  "A patch that verifies is landed on main; one that fails stays open for another push.",
  FRESH_SEEDS,
  "It becomes the record only if both runs clear the bar.",
  "A patch rejected on main is removed.",
];

/** What the two runs on main must do. */
export const PAIRING =
  "A record needs two independent runs on main with fresh seeds, and both must clear the bar. If one clears it and the other does not, the decision is recorded as a failed run and sets no record.";
/** `PAIRING` for inputs that are not salted. */
export const PAIRING_FIXED =
  "A record needs two independent runs on main, and both must clear the bar. If one clears it and the other does not, the decision is recorded as a failed run and sets no record.";

/** Whether the challenge's inputs are fixed (`judging.salted_inputs` false); salted otherwise. */
const fixed = (c: Json): boolean => get(c, "judging", "salted_inputs") === false;

/** The steps from a pull request to a record, for the challenge's inputs. */
export function steps(c: Json): string[] {
  return PATCH_STEPS.map((s) => (s === FRESH_SEEDS && fixed(c) ? FIXED_INPUTS : s));
}

/** The pipeline's pairing rule, never the maintainer's text. */
export function pairing(c: Json): string {
  return fixed(c) ? PAIRING_FIXED : PAIRING;
}

/** The gate's rules, one line each. Code in backticks. */
export function gateRules(c: Json): string[] {
  const slug = strOf(get(c, "slug"));
  const bytes = (k: string): string => {
    const n = asU64(get(c, k));
    return n === null ? "the cap" : bytesText(n);
  };
  const rules = [
    `The pull request adds exactly one file, \`challenges/${slug}/submissions/<id>.patch\`, and changes nothing else.`,
    "The challenge is open.",
    "The id is well-formed and starts with the pull request author's login and a hyphen.",
    "The id has not landed on main before and has no decision on main.",
    `The file is a regular file of at most ${bytes("max_patch_bytes")}.`,
    `The header names this challenge, every path is editable, the diff applies to the baseline, and the patched tree is at most ${bytes("max_bytes")} and differs from the baseline.`,
    "Builds-on is `baseline` or a landed patch.",
    "The patched tree differs from every landed patch's tree, so a copy cannot land as a new entry.",
  ];
  // After the rule on the patched tree. cb sets `haskell_policy` only where the policy applies.
  if (get(c, "haskell_policy") === true) rules.splice(6, 0, "The patched tree passes the Haskell source policy.");
  return rules;
}

/** The facts of the measurement, as [term, definition]. */
export function facts(c: Json): [string, Html][] {
  const j = get(c, "judging");
  const out: [string, Html][] = [];
  const statistic = get(j, "statistic");
  if (typeof statistic === "string" && rustTrim(statistic) !== "") out.push(["Statistic", untrustedPlain(statistic)]);
  out.push(["Pairing", text(pairing(c))]);
  const runner = get(j, "runner");
  if (typeof runner === "string" && rustTrim(runner) !== "") out.push(["Runner", untrustedPlain(runner)]);
  const salted = get(j, "salted_inputs");
  if (typeof salted === "boolean") out.push(["Inputs", text(salted ? "Salted per run" : "Fixed")]);
  out.push(["Large jumps", text("Promoted automatically; the verifier's checks are the only guard.")]);
  return out;
}

/** The context's cautions, the blank ones left out. Repository text: put each in through `untrustedPlain`. */
export function cautions(c: Json): string[] {
  return arr(get(c, "context", "cautions")).filter((s): s is string => typeof s === "string" && rustTrim(s) !== "");
}
