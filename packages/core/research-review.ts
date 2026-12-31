import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Phone review of research filter results (IG08). The research package owns its SQLite store, so Core reads the
// blind review queue and records reviews through its CLI, as it collects outcomes (IG07). A recorded review becomes
// a verified outcome at Core's next hourly collection.
const researchCli = fileURLToPath(new URL('../research/cli.py', import.meta.url));
export const phoneReviewNotes = 'Reviewed on the phone';
const runId = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const itemId = /^[a-f0-9]{64}$/;
const day = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;

export type ResearchItem = {
  run_id: string; item_id: string; topic_terms: string[]; title: string; url: string; published_on: string | null;
  retrieved_on: string; kind: 'excerpt' | 'summary'; text: string; claim: string;
};
export type ReviewQueue = { available: boolean; pending: number; reviewed: number; items: ResearchItem[] };
export type ReviewResult = 'recorded' | 'not_found' | 'conflict';
export type ResearchReview = {
  queue(): Promise<ReviewQueue>;
  review(input: { run_id: string; item_id: string; relevant: boolean }): Promise<ReviewResult>;
};
export const researchReviewSchema = {
  type: 'object', additionalProperties: false, required: ['run_id', 'item_id', 'relevant'],
  properties: {
    run_id: { type: 'string', pattern: runId.source },
    item_id: { type: 'string', pattern: itemId.source },
    relevant: { type: 'boolean' },
  },
} as const;

export class CliRefused extends Error {}

export function cli(path: string, args: string[], input?: string) {
  return new Promise<string>((resolve, reject) => {
    // Not -I: the CLI imports its sibling modules from the script directory. -E and -s still ignore the
    // environment and user site-packages.
    const child = execFile('python3', ['-E', '-s', '-B', researchCli, '--db', path, ...args], {
      env: { PATH: process.env.PATH }, timeout: 30_000, maxBuffer: 4 * 1024 * 1024,
    }, (error, stdout, stderr) => {
      if (!error) resolve(stdout);
      // Exit status 2 is the CLI refusing the input; anything else is a failure of the store.
      else reject((error as { code?: unknown }).code === 2 ? new CliRefused(String(stderr).trim()) : error);
    });
    child.stdin?.end(input ?? '');
  });
}

const text = (value: unknown, maximum: number) =>
  typeof value === 'string' && value.length > 0 && value.length <= maximum;

/** Checks the CLI's queue completely; one bad entry rejects the whole queue. */
export function reviewQueueFrom(value: unknown): ReviewQueue {
  const fail = (): never => { throw new Error('invalid_review_queue'); };
  const data = value && typeof value === 'object' ? value as Record<string, unknown> : fail();
  if (!Number.isSafeInteger(data.pending) || (data.pending as number) < 0 || !Number.isSafeInteger(data.reviewed) ||
      (data.reviewed as number) < 0 || !Array.isArray(data.items) || data.items.length > 20) {
    fail();
  }
  const items = (data.items as unknown[]).map((entry) => {
    const item = entry && typeof entry === 'object' ? entry as Record<string, unknown> : fail();
    if (typeof item.run_id !== 'string' || !runId.test(item.run_id) || typeof item.item_id !== 'string' ||
        !itemId.test(item.item_id) || !Array.isArray(item.topic_terms) || item.topic_terms.length < 1 ||
        item.topic_terms.length > 10 || !item.topic_terms.every((term) => text(term, 80)) ||
        !text(item.title, 300) || !text(item.url, 2048) || !/^https?:\/\//.test(item.url as string) ||
        !(item.published_on === null || (typeof item.published_on === 'string' && day.test(item.published_on))) ||
        typeof item.retrieved_on !== 'string' || !day.test(item.retrieved_on) ||
        (item.kind !== 'excerpt' && item.kind !== 'summary') || !text(item.text, 4000) || !text(item.claim, 600)) {
      fail();
    }
    return {
      run_id: item.run_id, item_id: item.item_id, topic_terms: item.topic_terms, title: item.title, url: item.url,
      published_on: item.published_on, retrieved_on: item.retrieved_on, kind: item.kind, text: item.text,
      claim: item.claim,
    } as ResearchItem;
  });
  return { available: true, pending: data.pending as number, reviewed: data.reviewed as number, items };
}

/** The research store at `path`. A missing store is an empty, unavailable queue, and reviews find nothing. */
export const researchReview = (path: string): ResearchReview => ({
  async queue() {
    if (!existsSync(path)) return { available: false, pending: 0, reviewed: 0, items: [] };
    return reviewQueueFrom(JSON.parse(await cli(path, ['review-queue'])));
  },
  async review({ run_id, item_id, relevant }) {
    if (!existsSync(path)) return 'not_found';
    try {
      await cli(path, ['filter-review', run_id], JSON.stringify({ item_id, relevant, notes: phoneReviewNotes }));
      return 'recorded';
    } catch (error) {
      if (!(error instanceof CliRefused)) throw error;
      // The same answer again is accepted by the CLI; only a different answer is refused this way.
      if (error.message.includes('different review')) return 'conflict';
      return 'not_found';
    }
  },
});
