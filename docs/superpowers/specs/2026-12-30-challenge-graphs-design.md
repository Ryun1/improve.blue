# Challenge pages: graphs that move, only improve, and link to people

Approved by Ryan on 2026-12-30 (short design). One pull request, `web/` only.

## Why

Challenge pages should feel alive and lead to the people behind the records. Today three graphs
appear to go backwards, which misreports what was judged.

## What was found

- `mldsa44-verify`, `slhdsa128s-verify` and `slhdsa-shake128s-verify` draw steps away from better.
  A record there is decided by `candidate/record` in the same run; the graph plots each run's raw
  speedup over the reference, which moves with the CI machine.
- `aero.css` switches off the line's draw animation on every page but the hub.
- Pictures link to GitHub only under "Earlier rounds", on submission pages and on People.

## What changes

1. **Direction.** On a challenge whose metric is `speedup`, the graph draws the chained record:
   the baseline times each record's mean `paired_ratio`. Its end label says `cumulative`, and
   tooltips give the measured value too. The headline, table, hub and brief keep the measured value.
2. **Motion.** When a graph scrolls into view its line draws once, left to right, in 1.5 s; the
   green area follows, and dots and faces pop in as the line reaches them. Still when the visitor
   prefers reduced motion, without scripts, and in print.
3. **People.** Every face in the graph, and every face with its name in the record holder box and
   the records tables, links to that person's GitHub profile.
4. **Tidying.** Names stay beside their pictures. The strip under the graph goes when there are no
   failed checks. Faces that would sit on each other are spread over rows, each joined to its dot.

## Approaches

- *Chained gains* (picked): shows what the judge decided, and every record is a step.
- *Best raw value so far*: also only improves, but real records would show no step.
- *Animation library*: not needed; CSS and a few lines of `enhance.js` do it.

## Calls made while planning

- The chain is keyed to the `speedup` metric, not to the presence of ratios: every challenge now
  records ratios. The Plutus graphs already only improve and match their headlines (chained they
  would differ by up to 3%), so they keep their measured values.
- If any drawn record on a `speedup` challenge lacks ratios, the whole graph is drawn raw: never two
  scales in one picture.
- The graph stops being `role="img"`, which hides links from screen readers. It becomes a named group.

## Not changing

Layout, colours, the hub, the People page, cb, and what is judged or stored.
