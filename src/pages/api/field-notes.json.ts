// Every non-draft field note, with full body text (raw Markdown).
// Same collection filter/order as the /field-notes pages.
import type { APIRoute } from 'astro';
import { getNotes, getStudies, abs, claimEvidenceUrls, noteClaims, seoDescription, seoTitle } from '../../data/site-content';
import { studiesCitedBy } from '../../data/note-links';
import { build } from '../../data/build';
import { noteTopic, noteTopics } from '../../data/note-topics';
import { noteRoles } from '../../data/byline';

export const GET: APIRoute = async () => {
  const notes = await getNotes();
  const evidence = await claimEvidenceUrls();
  const studies = await getStudies();
  const payload = {
    schemaVersion: '1.0',
    generatedAt: build.time.toISOString(),
    count: notes.length,
    topics: noteTopics(notes).map(({ label, slug, count, url, noteSlugs }) => ({ label, slug, count, url, noteSlugs })),
    fieldNotes: notes.map((e) => ({
      slug: e.id,
      title: seoTitle(e.data),
      description: seoDescription(e.data),
      url: abs(`/field-notes/${e.id}`),
      markdownUrl: abs(`/field-notes/${e.id}.md`),
      datePublished: e.data.date.toISOString(),
      // Who wrote it and who answers for it, as the note's byline says (t29077): author, reviewedBy,
      // publishedBy and the byline sentence itself.
      ...noteRoles(e.data.author),
      category: noteTopic(e.data),
      tags: e.data.tags,
      // The truth-layer claims the note states, each with where a person reads its evidence (t25645).
      claims: noteClaims(e, evidence),
      // The case studies the note links to, in /work order; each study lists it in fieldNotes (t29908).
      caseStudies: studiesCitedBy(e.body ?? '', studies).map((s) => ({ slug: s.id, url: abs(`/work/${s.id}`) })),
      body: e.body,
    })),
  };
  return new Response(JSON.stringify(payload, null, 2) + '\n', {
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
};
