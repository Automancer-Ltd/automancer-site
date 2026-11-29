/**
 * Who writes a field note and who answers for it, as the note's own byline says (t29077).
 *
 * Every note's page ends "Written by an Automancer agent · reviewed and published by <name>".
 * Before t29077 the machine views named that reviewer as the note's author: the JSON-LD
 * BlogPosting, /api/field-notes.json `author`, the Markdown twin's front matter and the JSON Feed
 * all said a person wrote what the page says an agent wrote. VISION.md: what a machine is told
 * never differs from what a person is shown. Every surface reads its byline and roles from here,
 * and tests/byline.test.ts holds each one to the sentence the page shows.
 *
 * A note's front matter `author` is the person who reviewed and published it (the page shows that
 * name beside the date); the writer is always an Automancer agent.
 */

/** Who wrote every field note, as the byline names it. */
export const NOTE_WRITER = 'An Automancer agent';

/** The byline sentence every note's page ends with, in the page's own words. */
export function noteByline(reviewer: string): string {
  return `Written by an Automancer agent · reviewed and published by ${reviewer}. Agents do the work; a human makes the call.`;
}

/** The roles a note's byline states, as machines are told them. */
export function noteRoles(reviewer: string) {
  return {
    author: NOTE_WRITER,
    reviewedBy: reviewer,
    publishedBy: reviewer,
    byline: noteByline(reviewer),
  };
}
