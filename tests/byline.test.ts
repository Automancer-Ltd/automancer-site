/**
 * Every machine view of a field note says who wrote it the way the note's page does (t29077).
 *
 * Each note's page ends "Written by an Automancer agent · reviewed and published by <name>".
 * Before t29077 the JSON-LD, /api/field-notes.json, the Markdown twin's front matter and the JSON
 * Feed named that reviewer as the author, so a search engine or an agent was told a person wrote
 * what the page says an agent wrote; llms-full.txt and the feeds left the byline out. VISION.md:
 * what a machine is told never differs from what a person is shown, and nothing is faked for a
 * score. This file reads the byline off each built page and holds every machine view to it.
 */
import { describe, expect, it } from 'vitest';
import { SITE_URL, contentPages, readDistFile, type BuiltPage } from './support/dist';
import { NOTE_WRITER } from '../src/data/byline';

type Node = Record<string, unknown>;
const graphOf = (page: BuiltPage): Node[] =>
  page.doc
    .querySelectorAll('script[type="application/ld+json"]')
    .map((s) => JSON.parse(s.text) as { '@graph'?: Node[] })
    .flatMap((g) => g['@graph'] ?? []);
const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

const BYLINE = /^Written by an Automancer agent · reviewed and published by (.+?)\. Agents do the work; a human makes the call\.$/;

interface Note {
  slug: string;
  page: BuiltPage;
  byline: string;
  reviewer: string;
}

const notes: Note[] = contentPages()
  .filter((p) => /^\/field-notes\/[^/]+\/$/.test(p.route))
  .map((page) => {
    const text = page.doc.querySelectorAll('main p').map((p) => squash(p.text)).find((t) => BYLINE.test(t)) ?? '';
    return { slug: page.route.split('/')[2]!, page, byline: text, reviewer: BYLINE.exec(text)?.[1] ?? '' };
  });

const api = JSON.parse(readDistFile('api/field-notes.json') ?? '{}') as {
  fieldNotes?: { slug: string; author?: string; reviewedBy?: string; publishedBy?: string; byline?: string }[];
};
const feed = JSON.parse(readDistFile('field-notes/feed.json') ?? '{}') as {
  authors?: { name: string }[];
  items?: { url: string; authors?: { name: string }[]; content_text?: string; content_html?: string }[];
};
const rss = readDistFile('field-notes/rss.xml') ?? '';
const llmsFull = readDistFile('llms-full.txt') ?? '';

describe('a field note’s byline, as every machine view states it', () => {
  it('every note page ends with its byline', () => {
    expect(notes.length, 'no field note pages were built').toBeGreaterThan(10);
    expect(notes.filter((n) => !n.reviewer).map((n) => n.slug), 'notes with no byline').toEqual([]);
  });

  it('JSON-LD: the company whose agent wrote it is the author, the byline is its credit and the reviewer reviewed the page', () => {
    for (const { slug, page, byline, reviewer } of notes) {
      const graph = graphOf(page);
      const org = graph.find((n) => [n['@type']].flat().includes('Organization'))!;
      const post = graph.find((n) => n['@type'] === 'BlogPosting')!;
      const webPage = graph.find((n) => n['@id'] === `${SITE_URL}/field-notes/${slug}/#webpage`)!;
      expect(post, `${slug} has no BlogPosting`).toBeTruthy();
      expect(post.author, `${slug}: the BlogPosting names someone other than the company as its author`).toEqual({ '@id': org['@id'] });
      expect(post.creditText, `${slug}: creditText is not the page's byline`).toBe(byline);
      const reviewedBy = webPage.reviewedBy as { '@id'?: string; name?: string };
      const named = reviewedBy?.['@id'] ? graph.find((n) => n['@id'] === reviewedBy['@id'])?.name : reviewedBy?.name;
      expect(named, `${slug}: the WebPage does not name the reviewer the byline names`).toBe(reviewer);
    }
  });

  it('/api/field-notes.json: author, reviewedBy, publishedBy and byline are the page’s', () => {
    for (const { slug, byline, reviewer } of notes) {
      const entry = api.fieldNotes?.find((n) => n.slug === slug);
      expect(entry, `${slug} is missing from /api/field-notes.json`).toBeTruthy();
      expect(
        { author: entry!.author, reviewedBy: entry!.reviewedBy, publishedBy: entry!.publishedBy, byline: entry!.byline },
        slug
      ).toEqual({ author: NOTE_WRITER, reviewedBy: reviewer, publishedBy: reviewer, byline });
    }
  });

  it('the Markdown twin: front matter names the writer and the reviewer, and the twin ends with the byline', () => {
    for (const { slug, byline, reviewer } of notes) {
      const twin = readDistFile(`field-notes/${slug}.md`) ?? '';
      const front = twin.split('\n---\n')[0]!;
      expect(front, `${slug}.md front matter`).toContain(`author: ${JSON.stringify(NOTE_WRITER)}`);
      expect(front, `${slug}.md front matter`).toContain(`reviewedBy: ${JSON.stringify(reviewer)}`);
      expect(front, `${slug}.md front matter`).toContain(`publishedBy: ${JSON.stringify(reviewer)}`);
      expect(twin, `${slug}.md`).toContain(`\n${byline}\n`);
    }
  });

  it('the feeds and llms-full.txt carry each note’s byline and name its writer', () => {
    expect(feed.authors?.map((a) => a.name), 'the field-notes feed names a person as the author of every note').toEqual(['Automancer']);
    for (const { slug, byline } of notes) {
      const url = `${SITE_URL}/field-notes/${slug}/`;
      const item = feed.items?.find((i) => i.url === url);
      expect(item?.authors?.map((a) => a.name), `${slug}: JSON Feed item authors`).toEqual([NOTE_WRITER]);
      expect(item?.content_text?.trimEnd().endsWith(byline), `${slug}: JSON Feed content_text lacks the byline`).toBe(true);
      expect(item?.content_html?.endsWith(`<p>${byline}</p>`), `${slug}: JSON Feed content_html lacks the byline`).toBe(true);

      const rssItem = rss.split('<item>').find((i) => i.includes(`<link>${url}</link>`)) ?? '';
      expect(rssItem, `${slug}: RSS item`).toContain(`<dc:creator>${NOTE_WRITER}</dc:creator>`);
      expect(rssItem, `${slug}: RSS content lacks the byline`).toContain(`<p>${byline}</p>`);

      const start = llmsFull.indexOf(`\nURL: ${url}\n`);
      expect(start, `${slug} has no section in llms-full.txt`).toBeGreaterThan(0);
      const end = llmsFull.indexOf(`\n${'='.repeat(72)}\n`, start);
      expect(llmsFull.slice(start, end > 0 ? end : undefined), `${slug}: llms-full.txt section lacks the byline`).toContain(byline);
    }
  });

  it('no machine view names a note’s reviewer as its author', () => {
    const reviewers = new Set(notes.map((n) => n.reviewer));
    for (const name of reviewers) {
      expect(api.fieldNotes?.filter((n) => n.author === name).map((n) => n.slug) ?? [], `/api/field-notes.json author: ${name}`).toEqual([]);
      expect(feed.items?.filter((i) => i.authors?.some((a) => a.name === name)).map((i) => i.url) ?? [], `JSON Feed author: ${name}`).toEqual([]);
    }
  });
});
