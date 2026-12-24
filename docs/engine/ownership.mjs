// @ts-check
// Whose income it is: gifts, clubbing and the HUF. Each amount carries where its money came from, and the
// income on it is taxed in the hands the rules point to. Reading, for a CA to confirm
// (ownership.income-on-clubbed-income): income earned on clubbed income is not clubbed again, so what the
// clubbed income earns in turn is the holder's own. Every clubbed result lists that reading.
//
// Rules from the Income-tax Act, 2025 as quoted in the blueprint: s.92 (gifts), s.99 (clubbing), s.156
// (no HUF rebate). Lines marked "reading" are interpretations a CA or lawyer must confirm.

/**
 * @typedef {object} Person
 * @property {string} id
 * @property {"individual" | "huf"} kind
 * @property {string} [spouseOf]      id of the spouse, if married
 * @property {string[]} [parents]     ids of the person's parents
 * @property {boolean} [minor]        under 18 in the tax year
 * @property {boolean} [ownSkillIncome] a minor's income from their own work or skill (not clubbed)
 * @property {boolean} [disability]   a minor with a disability (not clubbed)
 * @property {string[]} [members]     for an HUF, its members' ids
 * @property {string[]} [siblings]    brothers and sisters the data can't link through shared parents
 *
 * @typedef {{ from: string, how: "gift" | "own" | "will" | "inheritance", onMarriage?: boolean }} Source
 *   from: the giver's id, or the holder's own id for their own money; onMarriage: a gift received on the
 *   occasion of the holder's own marriage
 */

/** @param {Person[]} people */
const index = (people) => new Map(people.map((p) => [p.id, p]));

/**
 * People connected to a person, from the data: parents, children (people who list them as a parent),
 * siblings (a shared parent, or listed in either one's siblings) and spouse.
 * @param {Map<string, Person>} byId
 */
function family(byId) {
  const all = [...byId.values()];
  const parents = (/** @type {string} */ id) => (byId.get(id)?.parents ?? []).filter((p) => byId.has(p));
  const children = (/** @type {string} */ id) => all.filter((p) => (p.parents ?? []).includes(id)).map((p) => p.id);
  const spouse = (/** @type {string} */ id) => { const s = byId.get(id)?.spouseOf; return s && byId.has(s) ? [s] : []; };
  const siblings = (/** @type {string} */ id) => {
    const me = byId.get(id), out = new Set(me?.siblings ?? []);
    for (const p of all) if (p.id !== id && ((p.siblings ?? []).includes(id) || parents(id).some((q) => parents(p.id).includes(q)))) out.add(p.id);
    out.delete(id);
    return [...out].filter((x) => byId.has(x));
  };
  /** @param {(id: string) => string[]} step @param {string} id */
  const line = (step, id) => { const seen = new Set(), stack = step(id);
    while (stack.length) { const x = /** @type {string} */ (stack.pop()); if (!seen.has(x)) { seen.add(x); stack.push(...step(x)); } }
    return [...seen]; };
  return { parents, children, spouse, siblings, ascendants: (/** @type {string} */ id) => line(parents, id), descendants: (/** @type {string} */ id) => line(children, id) };
}

/**
 * How the giver is the receiver's "relative" for the gift rule, or null. For an individual (s.92(5)(g)(i),
 * the same list as the old Act's s.56(2)(x)): spouse; brother or sister; the spouse's brother or sister;
 * a parent's brother or sister; a lineal ascendant or descendant; the spouse's lineal ascendant or
 * descendant; and the spouse of anyone in that list after the first. For an HUF, only its members
 * (s.92(5)(g)(ii)). Relationships come from the family data: a person the data doesn't connect is treated
 * as not a relative, the cautious side.
 * @param {Person} giver @param {Person} receiver @param {Map<string, Person>} byId
 * @returns {string | null}
 */
export function relativeAs(giver, receiver, byId) {
  if (receiver.kind === "huf") return (receiver.members ?? []).includes(giver.id) ? "a member of the HUF" : null;
  const f = family(byId), r = receiver.id, sp = f.spouse(r);
  if (sp.includes(giver.id)) return "spouse";
  /** @type {Array<[string, string[]]>} */
  const groups = [
    ["brother or sister", f.siblings(r)],
    ["spouse's brother or sister", sp.flatMap(f.siblings)],
    ["parent's brother or sister", f.parents(r).flatMap(f.siblings)],
    ["lineal ascendant", f.ascendants(r)],
    ["lineal descendant", f.descendants(r)],
    ["spouse's lineal ascendant", sp.flatMap(f.ascendants)],
    ["spouse's lineal descendant", sp.flatMap(f.descendants)],
  ];
  for (const [name, ids] of groups) if (ids.includes(giver.id)) return name;
  for (const [name, ids] of groups) if (ids.some((id) => f.spouse(id).includes(giver.id))) return `spouse of a ${name}`;
  return null;
}

/**
 * Who is taxed on the income from money a holder holds, given where the money came from.
 * @param {{ holder: string, source: Source, otherIncome?: Record<string, number> }} x
 *   otherIncome: each parent's other income, used to pick the parent a minor's income joins
 * @param {Person[]} people
 * @returns {{ taxedIn: string, giftTaxable: boolean, reasons: string[], readings: string[] }}
 */
export function attribute(x, people) {
  const byId = index(people);
  const holder = byId.get(x.holder), giver = byId.get(x.source.from);
  if (!holder) throw new Error(`Unknown holder: ${x.holder}`);
  if (!giver) throw new Error(`Unknown giver: ${x.source.from}`);
  /** @type {string[]} */ const reasons = [];
  /** @type {string[]} */ const readings = [];
  let giftTaxable = false;

  const rel = giver.id !== holder.id ? relativeAs(giver, holder, byId) : null;
  if (x.source.how === "gift" && giver.id !== holder.id) {
    if (rel) reasons.push(`Gift from a relative (the receiver's ${rel}): not taxed on receipt (s.92(3)(a))`);
    else if (x.source.onMarriage && holder.kind === "individual") reasons.push("Gift received on the occasion of the receiver's marriage: not taxed on receipt (s.92(3)(b))");
    else { giftTaxable = true; reasons.push("Gift from someone who is not a relative: taxed as the receiver's income above Rs 50,000 a year (s.92(2)(m))"); }
  }
  const clubbed = (/** @type {string} */ to) => { readings.push("ownership.income-on-clubbed-income"); return { taxedIn: to, giftTaxable, reasons, readings }; };
  if (x.source.how === "will" || x.source.how === "inheritance") reasons.push("Received under a will or by inheritance: not taxed on receipt (s.92(3)(c))");

  // An HUF funded from a member's own money: the income stays the member's (s.99(3)).
  if (holder.kind === "huf") {
    if ((holder.members ?? []).includes(giver.id) && x.source.how !== "will" && x.source.how !== "inheritance") {
      reasons.push("A member's own money put into the HUF: its income is taxed as that member's (s.99(3))");
      readings.push("ownership.huf-own-money");
      return clubbed(giver.id);
    }
    if (x.source.how === "will") readings.push("ownership.will-to-huf");
    return { taxedIn: holder.id, giftTaxable, reasons, readings };
  }

  // A minor's income joins the parent with the higher other income (s.99(1)(c), s.99(5)(b)),
  // except income from the minor's own work or skill, or a minor with a disability.
  if (holder.minor && !holder.ownSkillIncome && !holder.disability) {
    const ps = (holder.parents ?? []).filter((id) => byId.has(id));
    if (ps.length) {
      const inc = x.otherIncome ?? {};
      const higher = ps.reduce((a, b) => ((inc[b] ?? 0) > (inc[a] ?? 0) ? b : a));
      reasons.push("A minor's income is added to the parent with the higher income (s.99(1)(c), s.99(5)(b))");
      return clubbed(higher);
    }
  }

  if (x.source.how === "gift" && giver.id !== holder.id && giver.kind === "individual") {
    // Spouse: clubbed to the giving spouse (s.99(1)(a)(ii)).
    if (holder.spouseOf === giver.id) {
      reasons.push("Money given to a spouse: its income is taxed as the giver's (s.99(1)(a)(ii))");
      return clubbed(giver.id);
    }
    // Son's wife: clubbed to the parent-in-law who gave it (s.99(1)(b), (d)).
    const spouse = holder.spouseOf ? byId.get(holder.spouseOf) : undefined;
    if (spouse && (spouse.parents ?? []).includes(giver.id)) {
      reasons.push("Money given to a son's wife: its income is taxed as the giving parent's (s.99(1)(b) and (d))");
      return clubbed(giver.id);
    }
    readings.push("ownership.no-clubbing-clause");
    reasons.push(`No clubbing clause covers a gift to ${rel ? `the giver's relative (the receiver's ${rel})` : "someone who is not a relative"} (s.99(1) names a spouse, a son's wife and minor children), so the income is the holder's`);
  }
  return { taxedIn: holder.id, giftTaxable, reasons, readings };
}

/**
 * Where an HUF of the user's own stands. It can be formed once the user marries, because it needs at
 * least one other member (a family of one is not an HUF; Surjit Lal Chhabda, C. Krishna Prasad). Parth's
 * decision is to form it only after marriage and once more dependants join, so the planner treats it as
 * formed only from the date he enters (formedOn), never from the marriage alone.
 * @param {Person} karta
 * @param {Person[]} people
 * @param {string} [formedOn] the date the user says the HUF was formed
 */
export function ownHufStatus(karta, people, formedOn) {
  const married = !!karta.spouseOf && people.some((p) => p.id === karta.spouseOf);
  const readings = ["ownership.huf-can-form-on-marriage"];
  if (!married) return { canBeFormed: false, formed: false, reason: "Can't be formed yet: one unmarried person can't create an HUF; it can be formed after marriage", readings };
  if (formedOn) return { canBeFormed: true, formed: true, formedOn, reason: `Formed on ${formedOn}`, readings };
  return { canBeFormed: true, formed: false, reason: "Can be formed now that you are married. You plan to form it once more dependants join, so the plan leaves it out until you enter the date it is formed", readings };
}
