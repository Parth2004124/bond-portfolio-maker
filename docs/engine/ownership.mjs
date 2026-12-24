// @ts-check
// Whose income it is: gifts, clubbing and the HUF. Each amount carries where its money came from, and the
// income on it is taxed in the hands the rules point to. Income on clubbed income is not clubbed: once the
// income is the holder's, what it earns in turn is the holder's too.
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
 *
 * @typedef {{ from: string, how: "gift" | "own" | "will" | "inheritance" }} Source
 *   from: the giver's id, or the holder's own id for their own money
 */

/** @param {Person[]} people */
const index = (people) => new Map(people.map((p) => [p.id, p]));

/**
 * Is the giver a "relative" of the receiver for the gift rule (s.92(5)(g))? For an individual: spouse,
 * lineal ascendant or descendant (siblings and others in the Act's list are not modelled). For an HUF,
 * only its own members.
 * @param {Person} giver @param {Person} receiver @param {Map<string, Person>} byId
 */
function isRelative(giver, receiver, byId) {
  if (receiver.kind === "huf") return (receiver.members ?? []).includes(giver.id);
  if (receiver.spouseOf === giver.id) return true;
  /** @param {Person} a @param {Person} b */
  const ascends = (a, b) => { const seen = new Set(); const stack = [...(b.parents ?? [])];
    while (stack.length) { const id = /** @type {string} */ (stack.pop()); if (id === a.id) return true; if (seen.has(id)) continue; seen.add(id); stack.push(...(byId.get(id)?.parents ?? [])); }
    return false; };
  return ascends(giver, receiver) || ascends(receiver, giver);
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

  if (x.source.how === "gift" && giver.id !== holder.id) {
    if (isRelative(giver, holder, byId)) reasons.push("Gift from a relative: not taxed on receipt (s.92(3)(a))");
    else { giftTaxable = true; reasons.push("Gift from someone who is not a relative: taxed as the receiver's income above Rs 50,000 a year (s.92(2)(m))"); }
  }
  if (x.source.how === "will" || x.source.how === "inheritance") reasons.push("Received under a will or by inheritance: not taxed on receipt (s.92(3)(c))");

  // An HUF funded from a member's own money: the income stays the member's (s.99(3)).
  if (holder.kind === "huf") {
    if ((holder.members ?? []).includes(giver.id) && x.source.how !== "will" && x.source.how !== "inheritance") {
      reasons.push("A member's own money put into the HUF: its income is taxed as that member's (s.99(3))");
      readings.push("ownership.huf-own-money");
      return { taxedIn: giver.id, giftTaxable, reasons, readings };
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
      return { taxedIn: higher, giftTaxable, reasons, readings };
    }
  }

  if (x.source.how === "gift" && giver.id !== holder.id && giver.kind === "individual") {
    // Spouse: clubbed to the giving spouse (s.99(1)(a)(ii)).
    if (holder.spouseOf === giver.id) {
      reasons.push("Money given to a spouse: its income is taxed as the giver's (s.99(1)(a)(ii))");
      return { taxedIn: giver.id, giftTaxable, reasons, readings };
    }
    // Son's wife: clubbed to the parent-in-law who gave it (s.99(1)(b), (d)).
    const spouse = holder.spouseOf ? byId.get(holder.spouseOf) : undefined;
    if (spouse && (spouse.parents ?? []).includes(giver.id)) {
      reasons.push("Money given to a son's wife: its income is taxed as the giving parent's (s.99(1)(b) and (d))");
      return { taxedIn: giver.id, giftTaxable, reasons, readings };
    }
    readings.push("ownership.gift-to-parent-not-clubbed");
    reasons.push("No clubbing clause covers this gift (s.99(1) names a spouse, a son's wife and minor children), so the income is the holder's");
  }
  return { taxedIn: holder.id, giftTaxable, reasons, readings };
}

/**
 * Whether an HUF of the user's own can exist yet: it needs at least one other member, which for the user
 * means a spouse (a family of one is not an HUF; Surjit Lal Chhabda, C. Krishna Prasad).
 * @param {Person} karta
 * @param {Person[]} people
 */
export function ownHufOpen(karta, people) {
  const married = karta.spouseOf && people.some((p) => p.id === karta.spouseOf);
  return married
    ? { open: true, readings: ["ownership.huf-forms-on-marriage"] }
    : { open: false, reason: "Not open yet: an HUF can't be created by one unmarried person; it begins on marriage", readings: ["ownership.huf-forms-on-marriage"] };
}
