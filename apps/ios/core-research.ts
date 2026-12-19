// Blind review of research filter results on the phone (IG08). Core lists triaged items without the filter's
// decision; the owner answers relevant or not, and each answer becomes a verified outcome for drift review.
export type ResearchItem = {
  run_id: string; item_id: string; topic_terms: string[]; title: string; url: string; published_on: string | null;
  retrieved_on: string; kind: 'excerpt' | 'summary'; text: string; claim: string;
};
export type ResearchQueue = { available: boolean; pending: number; reviewed: number; items: ResearchItem[] };
export type LiveResearch = { captured_at: string; research: ResearchQueue };

const fail = (): never => { throw new Error('Core returned an invalid research review response.'); };
const object = (value: unknown) => (value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : fail());
const count = (value: unknown) => (Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : fail());
const text = (value: unknown, max: number) => (typeof value === 'string' && value.length > 0 && value.length <= max
  ? value : fail());
const pattern = (value: unknown, format: RegExp) => (typeof value === 'string' && format.test(value) ? value : fail());
const day = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;

export function liveResearchFrom(value: unknown): LiveResearch {
  const data = object(value);
  const research = object(data.research);
  const items = Array.isArray(research.items) && research.items.length <= 20 ? research.items : fail();
  return {
    captured_at: typeof data.captured_at === 'string' && Number.isFinite(Date.parse(data.captured_at))
      ? data.captured_at : fail(),
    research: {
      available: typeof research.available === 'boolean' ? research.available : fail(),
      pending: count(research.pending), reviewed: count(research.reviewed),
      items: items.map((entry) => {
        const item = object(entry);
        const terms = Array.isArray(item.topic_terms) && item.topic_terms.length >= 1 && item.topic_terms.length <= 10
          ? item.topic_terms.map((term) => text(term, 80)) : fail();
        return {
          run_id: pattern(item.run_id, /^[a-z0-9][a-z0-9_-]{0,62}$/), item_id: pattern(item.item_id, /^[a-f0-9]{64}$/),
          topic_terms: terms, title: text(item.title, 300), url: pattern(item.url, /^https?:\/\/[^\s]{1,2040}$/),
          published_on: item.published_on === null ? null : pattern(item.published_on, day),
          retrieved_on: pattern(item.retrieved_on, day),
          kind: item.kind === 'excerpt' || item.kind === 'summary' ? item.kind : fail(),
          text: text(item.text, 4000), claim: text(item.claim, 600),
        };
      }),
    },
  };
}

/** The source's host, shown as plain text: the phone does not open research links. */
export function sourceHost(url: string) {
  return /^https?:\/\/([^/?#]+)/.exec(url)?.[1] ?? url;
}

export const reviewErrors: Record<string, string> = {
  research_item_not_found: 'Core no longer has this item. Refresh to see the current list.',
  research_review_conflict: 'This item already has a different answer. Reviews cannot be changed.',
};
