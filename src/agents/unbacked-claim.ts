// unbacked-claim.ts — a reply must not say work was delegated or done when no tool ran (ADR-068, ADR-079).
//
// A model can answer "I've delegated that" or "I've created those" without calling anything, and an instruction not to
// has not stopped it. Where a turn carries this check and the specialist was never called, the draft is held back and
// the model is made to call it; if the reply still claims work, the owner gets the truth instead.

/**
 * Statements about the budget in particular: that its specialist acted, that a card is there to approve, or that the
 * budget was changed. Narrow enough to check on any turn of the owner's web chat (ADR-079).
 */
const BUDGET_CLAIMS: RegExp[] = [
  /\bbudget (?:specialist|agent|assistant) (?:(?:has|have|had|will|just|already|now)\b|is (?:now )?\w+ing\b)/i,
  /\b(?:a|an|the) (?:(?:new|updated|revised) )?(?:budget|proposal|comment|rule|split)s?(?: (?:change|comment|rule|split))? card\b/i,
  /\bpress(?:ing)? [“"'*]*Apply\b/i,
  /\b(?:budget|categor(?:y|ies)) (?:has|have) (?:now |already )?been (?:updated|added|created|saved|proposed|changed|set)\b/i,
  /\bI(?:['’]ve| have)? (?:now |just |already |also )?(?:updated|added|saved|created|proposed|set)\b[^.!?]*\b(?:budget|categor(?:y|ies))\b/i,
  // A split of a transaction across categories (ADR-095).
  /\bI(?:['’]ve| have)? (?:now |just |already |also )?split\b[^.!?]*\b(?:transactions?|purchases?|payments?|charges?)\b/i,
  /\b(?:transactions?|purchases?|payments?|charges?|it) (?:has|have|is|was|were) (?:now |already )?(?:been )?split\b/i,
  // The projects specialist (ADR-096): that it acted, or that a card of proposed rocks, goals or issues is there.
  /\b(?:projects? (?:specialist|agent|assistant)|project manager) (?:(?:has|have|had|will|just|already|now)\b|is (?:now )?\w+ing\b)/i,
  /\b(?:a|an|the) (?:(?:new|updated|revised) )?(?:goals?|rocks?|issues?|to-?dos?|measurables?|plan|projects?)(?: and (?:goals?|rocks?|issues?|to-?dos?|tasks?))? (?:proposal )?card\b/i,
  // A pro forma (ADR-099): only the Project Manager can make one, and only as a draft the owner adopts, so a reply that
  // says one is ready, built or on the Projects page without that delegation is untrue.
  /\bpro[ -]?forma\b[^.!?]*\b(?:is|are|has been|have been|was|were)\s+(?:now\s+|all\s+|already\s+)?(?:ready|done|complete|built|created|set up|saved|added|in place|available|on the projects page)\b/i,
  /\bI(?:['’]ve| have)? (?:now |just |already |also )?(?:built|created|drafted|made|prepared|set up|put together|generated)\b[^.!?]*\bpro[ -]?forma\b/i,
  /\b(?:ready|available) to (?:view|see|review)\b[^.!?]*\bprojects? (?:page|tab)\b/i,
];

/** First-person, specialist or passive statements that work was handed on or done. */
const CLAIMS: RegExp[] = [
  /\bI(?:['’](?:ve|m|ll)| have| am| will)?(?:\s+(?:now|just|already|also|successfully|then))?\s+(?:delegat(?:e|ed|ing)|ask(?:ed|ing)? the budget agent|passed|passing|creat(?:e|ed|ing)|added|adding|updated|updating|set(?:ting)? up|saved|saving|proposed|proposing|sent|sending)\b/i,
  /\bthe budget agent (?:will|is|has|now)\b/i,
  /\byou(?:['’]ll| will| should) (?:now )?see (?:a|the) (?:proposal )?card\b/i,
  /\b(?:categories|budgets?|amounts|changes|proposal) (?:are|is|were|was|have been|has been) (?:now |already |all )?(?:set up|created|added|updated|saved|proposed|in place|ready)\b/i,
];
/** A question, an offer, a condition or a denial claims nothing. */
const NOT_A_CLAIM = /\?\s*$|\b(?:no|not|nothing|none|never|cannot|if|once|shall|would you)\b|n['’]t\b/i;

const states = (reply: string, claims: RegExp[]): boolean =>
  reply.split(/(?<=[.!?:])\s+|\n+/).some(sentence => !NOT_A_CLAIM.test(sentence) && claims.some(claim => claim.test(sentence)));

/** Any claim that work was handed on or done, the budget ones included. */
export function claimsUnbackedWork(reply: string): boolean {
  return states(reply, [...CLAIMS, ...BUDGET_CLAIMS]);
}

/** Only claims about the budget. */
export function claimsUnbackedBudgetWork(reply: string): boolean {
  return states(reply, BUDGET_CLAIMS);
}

/** Shown to the model, never to the owner. */
export const UNBACKED_CLAIM_CORRECTION =
  '[Curia runtime check] Your draft says work was delegated or done, but you called no tool in this turn, so nothing '
  + 'happened. The draft was not sent. Call delegate now to do what the principal asked, then reply only from its result.';

/** Sent instead of a reply that still claims work after the correction. */
export const UNBACKED_CLAIM_REPLY =
  'Nothing was done. I was about to tell you I had handled this, but I never passed it to the budget agent, so nothing '
  + 'was changed or proposed. Please send your request again.';
