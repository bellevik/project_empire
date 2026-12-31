// Invention proposals on the phone (P12-02). Core sends the best concepts that passed the skeptic and every gate;
// the owner compares them and answers pursue or decline. A decision records interest and starts no work.
export type PriorArt = { title: string; url: string; similarity: 'close' | 'distant'; difference: string };
export type Proposal = {
  concept_id: string; round_id: string; title: string; form: 'game' | 'website' | 'app' | 'service'; hook: string;
  description: string; mechanisms: string[]; audience: string; what_is_new: string; first_test: string;
  prior_art: PriorArt[]; rights_risk: 'low' | 'medium'; rights_notes: string; counterargument: string;
  falsification_test: string; owner_minutes_per_week: number; score_out_of_100: number;
  scores: Record<string, number>; close_prior_art: number;
};
export type ProposalList = {
  available: boolean; pending: number; rejected: number; pursued: number; declined: number; items: Proposal[];
};
export type LiveProposals = { captured_at: string; proposals: ProposalList };

const criteria = ['demand_evidence', 'repeatability', 'automation', 'margin', 'speed', 'scalability',
  'differentiation', 'distribution', 'owner_time', 'upside'];
const fail = (): never => { throw new Error('Core returned an invalid proposals response.'); };
const object = (value: unknown) => (value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : fail());
const count = (value: unknown, max = Number.MAX_SAFE_INTEGER) =>
  (Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= max ? value as number : fail());
const text = (value: unknown, max: number) => (typeof value === 'string' && value.length > 0 && value.length <= max
  ? value : fail());
const oneOf = <T extends string>(value: unknown, options: readonly T[]) =>
  (options.includes(value as T) ? value as T : fail());
const pattern = (value: unknown, format: RegExp) => (typeof value === 'string' && format.test(value) ? value : fail());

export function liveProposalsFrom(value: unknown): LiveProposals {
  const data = object(value);
  const list = object(data.proposals);
  const items = Array.isArray(list.items) && list.items.length <= 3 ? list.items : fail();
  return {
    captured_at: typeof data.captured_at === 'string' && Number.isFinite(Date.parse(data.captured_at))
      ? data.captured_at : fail(),
    proposals: {
      available: typeof list.available === 'boolean' ? list.available : fail(),
      pending: count(list.pending), rejected: count(list.rejected), pursued: count(list.pursued),
      declined: count(list.declined),
      items: items.map((entry) => {
        const item = object(entry);
        const scores = object(item.scores);
        if (Object.keys(scores).sort().join() !== [...criteria].sort().join()) fail();
        const mechanisms = Array.isArray(item.mechanisms) && item.mechanisms.length >= 2 && item.mechanisms.length <= 4
          ? item.mechanisms.map((name) => text(name, 80)) : fail();
        const prior = Array.isArray(item.prior_art) && item.prior_art.length >= 1 && item.prior_art.length <= 12
          ? item.prior_art : fail();
        const score = item.score_out_of_100;
        return {
          concept_id: pattern(item.concept_id, /^invent-[0-9]{8}-[1-5]$/),
          round_id: pattern(item.round_id, /^invent-[0-9]{8}$/),
          title: text(item.title, 80), form: oneOf(item.form, ['game', 'website', 'app', 'service'] as const),
          hook: text(item.hook, 200), description: text(item.description, 1200), mechanisms,
          audience: text(item.audience, 300), what_is_new: text(item.what_is_new, 600),
          first_test: text(item.first_test, 600),
          prior_art: prior.map((art) => {
            const entry = object(art);
            return { title: text(entry.title, 300), url: pattern(entry.url, /^https?:\/\/[^\s]{1,2040}$/),
              similarity: oneOf(entry.similarity, ['close', 'distant'] as const), difference: text(entry.difference, 400) };
          }),
          rights_risk: oneOf(item.rights_risk, ['low', 'medium'] as const), rights_notes: text(item.rights_notes, 600),
          counterargument: text(item.counterargument, 1600), falsification_test: text(item.falsification_test, 1600),
          owner_minutes_per_week: count(item.owner_minutes_per_week, 29),
          score_out_of_100: typeof score === 'number' && Number.isFinite(score) && score >= 0 && score <= 100 ? score : fail(),
          scores: Object.fromEntries(criteria.map((name) => [name, count(scores[name], 5)])),
          close_prior_art: count(item.close_prior_art, 12),
        };
      }),
    },
  };
}

/** The closest prior art first: close before distant, in Core's order otherwise. */
export function closestPriorArt(proposal: Proposal) {
  return [...proposal.prior_art].sort((a, b) => Number(a.similarity === 'distant') - Number(b.similarity === 'distant'));
}

export const proposalErrors: Record<string, string> = {
  proposal_not_found: 'Core no longer offers this proposal. Refresh to see the current list.',
  proposal_decision_conflict: 'This proposal already has a different decision. Decisions cannot be changed.',
};
