# Tests

Everything here runs on every pull request (`.github/workflows/test.yml`). Nothing in this folder, or in
`node_modules`, is shipped to the site.

| Folder | What it holds | Run |
|---|---|---|
| `unit/` | One test file per engine module, plus the code-layout rules (`boundaries.test.mjs`) | `npm test` |
| `golden/cases/` | Hand-worked cases from the blueprint, one JSON file each | `npm test` |
| `property/` | Seeded random tests of rules that must always hold | `npm test` |
| `e2e/` | One browser smoke test of each page, on desktop and phone width | `npm run e2e` |
| `test_planner.py` | The Python bond picker, kept as a cross-check | `python -m pytest -q tests/test_planner.py` |
| `check_math.mjs` | The small bond planner's 21 tax checks (the first family page's checks went with it) | `npm run test:legacy` |

`npm run coverage` runs the same Node tests and fails if line coverage of `docs/engine` falls below 95%.
`npm run typecheck` checks the JSDoc types in the engine.

## A hand-worked case

```json
{
  "id": "tax.new.relief-12.1L",
  "module": "tax/holder",
  "inputs": { "...": "what the engine function is given" },
  "expected": { "tax": 10400 },
  "tolerance": 1,
  "rounded": false,
  "working": "Slab 61,500, capped at the 10,000 above 12L; x 1.04",
  "workedBy": "hand, from the slab tables (blueprint)",
  "source": "blueprint, Hand-worked test cases",
  "status": "waiting"
}
```

- `status` is `waiting` until the pull request that builds its module adds an adapter in
  `golden/adapters.mjs`; from then on it must be `active` and pass.
- `rounded` says whether the expected tax is rounded to the nearest Rs 10 as the Act does.
- An expected value changes only in a pull request that says why and adds a line to the blueprint's
  change log. CI lists every changed expected value in the job summary (`npm run golden-diff`).

## Property tests

Each property runs 500 seeded random cases. On a failure the seed is printed; replay it with
`FC_SEED=<seed> npm test`.
