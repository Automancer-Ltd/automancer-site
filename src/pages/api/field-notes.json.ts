// Every non-draft field note, with full body text (raw Markdown).
// Same collection filter/order as the /field-notes pages.
import type { APIRoute } from 'astro';
import { getNotes, abs, claimEvidenceUrls, noteClaims } from '../../data/site-content';
import { build } from '../../data/build';
import { noteTopic, noteTopics } from '../../data/note-topics';
import { noteRoles } from '../../data/byline';

export const GET: APIRoute = async () => {
  const notes = await getNotes();
  const evidence = await claimEvidenceUrls();
  const payload = {
    schemaVersion: '1.0',
    generatedAt: build.time.toISOString(),
    count: notes.length,
    topics: noteTopics(notes).map(({ label, slug, count, url, noteSlugs }) => ({ label, slug, count, url, noteSlugs })),
    fieldNotes: notes.map((e) => ({
      slug: e.id,
      title: e.data.title,
      description: e.data.description,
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
      body: e.body,
    })),
  };
  return new Response(JSON.stringify(payload, null, 2) + '\n', {
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
};
