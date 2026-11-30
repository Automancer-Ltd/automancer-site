/**
 * Buyer pages lead to the field notes written from them (t29908; src/data/note-links.ts).
 *
 * Fifteen of the nineteen notes link to the case study they were written from, but no case study
 * and not /services/ linked a single note: a buyer who read the work, or compared the prices, had
 * only the menu to find the notes that answer their next question. Each case study now offers the
 * notes that link to it, /services/ the notes that discuss its offers by name, and the machine
 * views publish the same links both ways. These tests read the built pages, not the ranking code:
 * a note is "from this work" only if its own page links to the study.
 */
import { describe, expect, it } from 'vitest';
import { SITE_URL, contentPages, readDistFile, type BuiltPage } from './support/dist';
import { NOTES_SHOWN, SERVICE_MENTIONS_MIN } from '../src/data/note-links';
import { services } from '../src/data/business';

type Node = Record<string, unknown>;
const pages = contentPages();
const notePages = pages.filter((p) => /^\/field-notes\/[^/]+\/$/.test(p.route));
const studyPages = pages.filter((p) => /^\/work\/[^/]+\/$/.test(p.route));
const slugOf = (route: string) => route.split('/').filter(Boolean).pop()!;
const graphOf = (page: BuiltPage): Node[] =>
  page.doc
    .querySelectorAll('script[type="application/ld+json"]')
    .map((s) => JSON.parse(s.text) as { '@graph'?: Node[] })
    .flatMap((g) => g['@graph'] ?? []);

/** How often a note's own words link to each study, read off its built page. */
const studyLinks = (note: BuiltPage): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const a of note.doc.querySelectorAll('.prose a[href^="/work/"]')) {
    const slug = /^\/work\/([^/#]+)\/?/.exec(a.getAttribute('href') ?? '')?.[1];
    if (slug) counts.set(slug, (counts.get(slug) ?? 0) + 1);
  }
  return counts;
};
const linksByNote = new Map(notePages.map((p) => [slugOf(p.route), studyLinks(p)]));
const offered = (page: BuiltPage) =>
  page.doc.querySelectorAll('nav[data-note-links] .note-list a').map((a) => slugOf(a.getAttribute('href') ?? ''));

const caseStudies = (JSON.parse(readDistFile('api/case-studies.json')!) as {
  caseStudies: { slug: string; url: string; fieldNotes: { slug: string; title: string; url: string }[] }[];
}).caseStudies;
const fieldNotes = (JSON.parse(readDistFile('api/field-notes.json')!) as {
  fieldNotes: { slug: string; title: string; caseStudies: { slug: string; url: string }[] }[];
}).fieldNotes;

describe('a case study leads to the field notes written from it', () => {
  it('most notes link to a study, so the links run back from every study a note cites', () => {
    const citing = [...linksByNote.values()].filter((m) => m.size > 0).length;
    expect(citing, 'notes that link to a case study').toBeGreaterThanOrEqual(10);
    expect(studyPages.length).toBe(caseStudies.length);
  });

  for (const study of studyPages) {
    const slug = slugOf(study.route);
    it(`${study.route} shows the notes that link to it, most links first, as navigation`, () => {
      const citing = [...linksByNote].filter(([, m]) => (m.get(slug) ?? 0) > 0);
      const shown = offered(study);
      expect(shown, `${study.route} offers ${shown.length} notes`).toHaveLength(Math.min(NOTES_SHOWN, citing.length));
      const counts = shown.map((n) => linksByNote.get(n)?.get(slug) ?? 0);
      for (const [i, note] of shown.entries()) expect(counts[i], `${note} does not link to ${study.route}`).toBeGreaterThan(0);
      expect([...counts].sort((a, b) => b - a), 'most links first').toEqual(counts);
      // The fewest-linked note shown has at least as many links as any note left out.
      const left = citing.filter(([n]) => !shown.includes(n)).map(([, m]) => m.get(slug)!);
      if (shown.length) expect(Math.max(0, ...left)).toBeLessThanOrEqual(Math.min(...counts));
      const nav = study.doc.querySelector('nav[data-note-links]');
      if (shown.length) {
        expect(nav!.getAttribute('data-page-words'), 'counted as the page\'s words').toBe('skip');
        expect(nav!.getAttribute('aria-label')).toBe('Field notes from this work');
        expect(nav!.querySelector('h2')!.text.trim()).toBe('Field notes from this work');
      }
    });

    it(`/api/case-studies.json lists every note that links to ${study.route}, in the page's order`, () => {
      const payload = caseStudies.find((c) => c.slug === slug)!;
      const citing = [...linksByNote].filter(([, m]) => (m.get(slug) ?? 0) > 0).map(([n]) => n);
      expect(payload.fieldNotes.map((n) => n.slug).sort()).toEqual([...citing].sort());
      expect(payload.fieldNotes.slice(0, NOTES_SHOWN).map((n) => n.slug)).toEqual(offered(study));
      for (const n of payload.fieldNotes) {
        expect(n.url).toBe(`${SITE_URL}/field-notes/${n.slug}/`);
        expect(n.title).toBe(fieldNotes.find((f) => f.slug === n.slug)!.title);
      }
    });
  }
});

describe('a field note names the work it was written from, for machines too', () => {
  for (const note of notePages) {
    const slug = slugOf(note.route);
    const cited = [...(linksByNote.get(slug)?.keys() ?? [])];
    it(`${note.route}: /api/field-notes.json caseStudies and its BlogPosting citation are the studies it links to`, () => {
      const payload = fieldNotes.find((f) => f.slug === slug)!;
      expect(payload.caseStudies.map((s) => s.slug).sort()).toEqual([...cited].sort());
      for (const s of payload.caseStudies) {
        expect(s.url).toBe(`${SITE_URL}/work/${s.slug}/`);
        expect(caseStudies.find((c) => c.slug === s.slug)!.fieldNotes.map((n) => n.slug)).toContain(slug);
      }
      const posting = graphOf(note).find((n) => n['@type'] === 'BlogPosting')!;
      const citation = (posting.citation ?? []) as { '@type': string; headline: string; url: string }[];
      expect(citation.map((c) => c.url).sort()).toEqual(cited.map((s) => `${SITE_URL}/work/${s}/`).sort());
      for (const c of citation) {
        // The same article, by the headline and address the study's own page publishes.
        const study = studyPages.find((p) => `${SITE_URL}${p.route}` === c.url)!;
        const article = graphOf(study).find((n) => n['@type'] === 'Article')!;
        expect(c).toEqual({ '@type': 'Article', headline: article.headline, url: article.url });
      }
    });
  }
});

describe('/services/ leads to the notes that discuss its offers', () => {
  const page = pages.find((p) => p.route === '/services/')!;
  const names = services.map((s) => s.name);
  const mentions = (text: string) => names.reduce((sum, name) => sum + text.split(name).length - 1, 0);

  it(`shows ${NOTES_SHOWN} notes, each naming the offers at least ${SERVICE_MENTIONS_MIN} times on its own page`, () => {
    const shown = offered(page);
    expect(shown).toHaveLength(NOTES_SHOWN);
    expect(new Set(shown).size).toBe(shown.length);
    for (const slug of shown) {
      const note = notePages.find((p) => slugOf(p.route) === slug)!;
      const words = `${note.doc.querySelector('h1')!.text}\n${note.doc.querySelector('.prose')!.text}`;
      expect(mentions(words), `${slug} names the offers`).toBeGreaterThanOrEqual(SERVICE_MENTIONS_MIN);
    }
    const nav = page.doc.querySelector('nav[data-note-links]')!;
    expect(nav.getAttribute('data-page-words')).toBe('skip');
    expect(nav.querySelector('h2')!.text.trim()).toBe('Field notes on these services');
  });

  it('puts a note whose title names an offer first', () => {
    const first = notePages.find((p) => slugOf(p.route) === offered(page)[0])!;
    expect(mentions(first.doc.querySelector('h1')!.text), `${first.route} title`).toBeGreaterThan(0);
  });
});
