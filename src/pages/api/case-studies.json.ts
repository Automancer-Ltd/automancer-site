// Every non-draft case study, with full body text (raw Markdown).
// Same collection filter/order as the /work pages.
import type { APIRoute } from 'astro';
import { getStudies, getNotes, abs, seoDescription, seoTitle } from '../../data/site-content';
import { notesCitingStudy } from '../../data/note-links';
import { build } from '../../data/build';

export const GET: APIRoute = async () => {
  const studies = await getStudies();
  const notes = (await getNotes()).map((n) => ({ id: n.id, date: n.data.date, body: n.body ?? '', title: seoTitle(n.data) }));
  const payload = {
    schemaVersion: '1.0',
    generatedAt: build.time.toISOString(),
    count: studies.length,
    note: 'All case studies are anonymised at launch until written client sign-off; every fact is taken from real delivered work.',
    caseStudies: studies.map((e) => ({
      slug: e.id,
      title: seoTitle(e.data),
      headline: e.data.headline,
      description: seoDescription(e.data),
      url: abs(`/work/${e.id}`),
      markdownUrl: abs(`/work/${e.id}.md`),
      datePublished: e.data.date.toISOString(),
      sector: e.data.sector,
      tags: e.data.tags,
      status: e.data.status,
      stats: e.data.stats.map((s) => ({ value: s.v, label: s.l, claims: s.claims })),
      facts: e.data.facts.map((s) => ({ value: s.v, label: s.l, claims: s.claims })),
      // The field notes that link to this study, most links first; its page shows the first three
      // under "Field notes from this work" (src/data/note-links.ts, t29908).
      fieldNotes: notesCitingStudy(e.id, notes).map((n) => ({ slug: n.id, title: n.title, url: abs(`/field-notes/${n.id}`) })),
      body: e.body,
    })),
  };
  return new Response(JSON.stringify(payload, null, 2) + '\n', {
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
};
