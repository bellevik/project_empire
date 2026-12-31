import { existsSync } from 'node:fs';
import { CliRefused, cli } from './research-review.ts';

// Invention proposals on the phone (P12-02). The research store ranks concepts that passed the skeptic and every
// deterministic gate; Core shows the best three side by side and records the owner's pursue or decline. A decision
// records interest only: pursuing a concept starts nothing until it is promoted into the plan.
const conceptId = /^invent-[0-9]{8}-[1-5]$/;
const roundId = /^invent-[0-9]{8}$/;
const criteria = ['demand_evidence', 'repeatability', 'automation', 'margin', 'speed', 'scalability',
  'differentiation', 'distribution', 'owner_time', 'upside'] as const;

export type PriorArt = { title: string; url: string; similarity: 'same' | 'close' | 'distant'; difference: string };
export type Proposal = {
  concept_id: string; round_id: string; title: string; form: 'game' | 'website' | 'app' | 'service'; hook: string;
  description: string; mechanisms: string[]; audience: string; what_is_new: string; first_test: string;
  prior_art: PriorArt[]; rights_risk: 'low' | 'medium'; rights_notes: string; counterargument: string;
  falsification_test: string; owner_minutes_per_week: number; score_out_of_100: number;
  scores: Record<typeof criteria[number], number>; close_prior_art: number;
};
export type ProposalList = {
  available: boolean; pending: number; rejected: number; pursued: number; declined: number; items: Proposal[];
};
export type DecisionResult = 'recorded' | 'not_found' | 'conflict';
export type Proposals = {
  list(): Promise<ProposalList>;
  decide(input: { concept_id: string; decision: 'pursue' | 'decline' }): Promise<DecisionResult>;
};
export const proposalDecisionSchema = {
  type: 'object', additionalProperties: false, required: ['concept_id', 'decision'],
  properties: {
    concept_id: { type: 'string', pattern: conceptId.source },
    decision: { type: 'string', enum: ['pursue', 'decline'] },
  },
} as const;
export const emptyProposals: ProposalList = { available: false, pending: 0, rejected: 0, pursued: 0, declined: 0, items: [] };

/** Checks the CLI's list completely; one bad entry rejects the whole list. */
export function proposalsFrom(value: unknown): ProposalList {
  const fail = (): never => { throw new Error('invalid_proposals'); };
  const object = (entry: unknown) => (entry && typeof entry === 'object' && !Array.isArray(entry)
    ? entry as Record<string, unknown> : fail());
  const text = (entry: unknown, maximum: number) =>
    (typeof entry === 'string' && entry.length > 0 && entry.length <= maximum ? entry : fail());
  const count = (entry: unknown, maximum = Number.MAX_SAFE_INTEGER) =>
    (Number.isSafeInteger(entry) && (entry as number) >= 0 && (entry as number) <= maximum ? entry as number : fail());
  const oneOf = <T extends string>(entry: unknown, options: readonly T[]) =>
    (options.includes(entry as T) ? entry as T : fail());
  const data = object(value);
  const items = Array.isArray(data.items) && data.items.length <= 3 ? data.items : fail();
  return {
    available: true, pending: count(data.pending), rejected: count(data.rejected), pursued: count(data.pursued),
    declined: count(data.declined),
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
        concept_id: typeof item.concept_id === 'string' && conceptId.test(item.concept_id) ? item.concept_id : fail(),
        round_id: typeof item.round_id === 'string' && roundId.test(item.round_id) ? item.round_id : fail(),
        title: text(item.title, 80), form: oneOf(item.form, ['game', 'website', 'app', 'service'] as const),
        hook: text(item.hook, 200), description: text(item.description, 1200), mechanisms,
        audience: text(item.audience, 300), what_is_new: text(item.what_is_new, 600),
        first_test: text(item.first_test, 600),
        prior_art: prior.map((art) => {
          const entry = object(art);
          return {
            title: text(entry.title, 300),
            url: typeof entry.url === 'string' && /^https?:\/\/[^\s]{1,2040}$/.test(entry.url) ? entry.url : fail(),
            similarity: oneOf(entry.similarity, ['close', 'distant'] as const), difference: text(entry.difference, 400),
          };
        }),
        rights_risk: oneOf(item.rights_risk, ['low', 'medium'] as const), rights_notes: text(item.rights_notes, 600),
        counterargument: text(item.counterargument, 1600), falsification_test: text(item.falsification_test, 1600),
        owner_minutes_per_week: count(item.owner_minutes_per_week, 29),
        score_out_of_100: typeof score === 'number' && Number.isFinite(score) && score >= 0 && score <= 100 ? score : fail(),
        scores: Object.fromEntries(criteria.map((name) => [name, count(scores[name], 5)])) as Proposal['scores'],
        close_prior_art: count(item.close_prior_art, 12),
      };
    }),
  };
}

/** The research store at `path`. A missing store is an empty, unavailable list, and decisions find nothing. */
export const researchProposals = (path: string): Proposals => ({
  async list() {
    if (!existsSync(path)) return emptyProposals;
    return proposalsFrom(JSON.parse(await cli(path, ['proposals'])));
  },
  async decide({ concept_id, decision }) {
    if (!existsSync(path)) return 'not_found';
    try {
      await cli(path, ['proposal-decide'], JSON.stringify({ concept_id, decision }));
      return 'recorded';
    } catch (error) {
      if (!(error instanceof CliRefused)) throw error;
      return error.message.includes('different decision') ? 'conflict' : 'not_found';
    }
  },
});
