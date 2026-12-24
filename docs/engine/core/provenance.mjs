// @ts-check
// Assumption registry. Every figure the engine uses comes from here, and every result says which
// entries it read, so the page can show each number's sources without adding any of its own.
// Pure module: no page code, no network.

/**
 * @typedef {"source" | "default" | "reading" | "input"} Kind
 *   source  - a fact read from a named source, with its dates
 *   default - a planner assumption, with the reason it was chosen
 *   reading - an interpretation of law that a CA or lawyer must confirm
 *   input   - a value the user entered or changed
 */
/**
 * @typedef {object} Source
 * @property {string} title
 * @property {string} [url]
 * @property {string} [asOf]     ISO date the figure applies from or was published
 * @property {string} [checked]  ISO date someone last checked it at the source
 */
/**
 * @typedef {object} Assumption
 * @property {string} id
 * @property {string} label
 * @property {unknown} value
 * @property {string} unit
 * @property {Kind} kind
 * @property {Source} [source]
 * @property {string} [reason]
 * @property {string} [validFrom]
 * @property {string} [validTo]
 * @property {boolean} [caPoint]
 * @property {{ value: unknown, kind: Kind }} [replaces]  set when the user changed a value
 */

export const KINDS = /** @type {const} */ (["source", "default", "reading", "input"]);
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const ID = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/;

/**
 * Problems with one registry entry; an empty list means it is valid.
 * @param {any} e
 * @returns {string[]}
 */
export function validateEntry(e) {
  const p = [];
  if (!e || typeof e !== "object") return ["entry is not an object"];
  const id = typeof e.id === "string" ? e.id : "(no id)";
  if (typeof e.id !== "string" || !ID.test(e.id)) p.push(`${id}: id must be lower-case words joined by dots or dashes`);
  if (typeof e.label !== "string" || !e.label.trim()) p.push(`${id}: label is missing`);
  if (!("value" in e) || e.value === undefined) p.push(`${id}: value is missing`);
  if (typeof e.value === "number" && !Number.isFinite(e.value)) p.push(`${id}: value is not a finite number`);
  if (typeof e.unit !== "string" || !e.unit.trim()) p.push(`${id}: unit is missing`);
  if (!KINDS.includes(e.kind)) p.push(`${id}: kind must be one of ${KINDS.join(", ")}`);
  for (const k of ["validFrom", "validTo"]) if (e[k] !== undefined && !ISO.test(e[k])) p.push(`${id}: ${k} must be an ISO date`);
  if (e.validFrom && e.validTo && e.validFrom > e.validTo) p.push(`${id}: validFrom is after validTo`);
  const s = e.source;
  if (s !== undefined) {
    if (typeof s !== "object" || typeof s.title !== "string" || !s.title.trim()) p.push(`${id}: source needs a title`);
    else for (const k of ["asOf", "checked"]) if (s[k] !== undefined && !ISO.test(s[k])) p.push(`${id}: source.${k} must be an ISO date`);
  }
  if (e.kind === "source" && (!s || !s.checked)) p.push(`${id}: a source entry needs source.title and source.checked`);
  if (e.kind === "default" && (typeof e.reason !== "string" || !e.reason.trim())) p.push(`${id}: a default needs a reason`);
  if (e.kind === "reading" && (!s || e.caPoint !== true)) p.push(`${id}: a reading needs a source and caPoint: true`);
  return p;
}

/**
 * Build a registry from a list of entries. Throws if any entry is invalid or an id repeats.
 * @param {Assumption[]} entries
 */
export function createRegistry(entries) {
  if (!Array.isArray(entries)) throw new TypeError("registry entries must be a list");
  /** @type {Map<string, Assumption>} */
  const byId = new Map();
  const problems = [];
  for (const e of entries) {
    problems.push(...validateEntry(e));
    if (e && typeof e.id === "string") {
      if (byId.has(e.id)) problems.push(`${e.id}: id appears twice`);
      byId.set(e.id, Object.freeze({ ...e }));
    }
  }
  if (problems.length) throw new Error("Invalid assumption registry:\n" + problems.join("\n"));
  return makeRegistry(byId);
}

/** @param {Map<string, Assumption>} byId */
function makeRegistry(byId) {
  return Object.freeze({
    /** @param {string} id */
    has: (id) => byId.has(id),
    /** @param {string} id @returns {Assumption} */
    get(id) {
      const e = byId.get(id);
      if (!e) throw new Error(`Unknown assumption: ${id}`);
      return e;
    },
    /** @returns {Assumption[]} entries sorted by id */
    list: () => [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    /**
     * A new registry in which the user has changed one value. The entry becomes kind "input" and keeps
     * what it replaced, so the page can show both.
     * @param {string} id
     * @param {unknown} value
     */
    override(id, value) {
      const e = byId.get(id);
      if (!e) throw new Error(`Unknown assumption: ${id}`);
      if (value === undefined || (typeof value === "number" && !Number.isFinite(value))) throw new TypeError(`${id}: value must be defined and finite`);
      const next = new Map(byId);
      const original = e.replaces ?? { value: e.value, kind: e.kind };
      next.set(id, Object.freeze({ ...e, value, kind: /** @type {Kind} */ ("input"), replaces: original }));
      return makeRegistry(next);
    },
  });
}

/**
 * A reading context for one calculation. Every value read through it is recorded, so the result can
 * list the entries it depended on.
 * @param {ReturnType<typeof createRegistry>} registry
 * @param {{ today: string }} opts  today as an ISO date, passed in so results never depend on the clock
 */
export function createContext(registry, { today }) {
  if (typeof today !== "string" || !ISO.test(today)) throw new TypeError("today must be an ISO date");
  /** @type {Set<string>} */
  const used = new Set();
  return Object.freeze({
    today,
    /** @param {string} id */
    value(id) {
      const e = registry.get(id);
      used.add(id);
      return e.value;
    },
    /** @param {string} id */
    entry(id) {
      const e = registry.get(id);
      used.add(id);
      return e;
    },
    /** ids read so far, sorted */
    uses: () => [...used].sort(),
    /** entries read so far whose validTo is before today */
    stale: () => [...used].sort().filter((id) => {
      const e = registry.get(id);
      return Boolean(e.validTo && e.validTo < today);
    }),
  });
}
