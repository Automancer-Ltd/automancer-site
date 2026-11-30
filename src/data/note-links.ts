/**
 * Which field notes a buyer page leads to (t29908).
 *
 * The notes answer the questions a buyer asks next, but until this slice only the navigation and
 * the footer led to them: no case study, and not the price page, linked a single note, though 15
 * of the 19 notes link to the work they were written from. The links below are the notes' own:
 *
 * - A case study offers the notes that link to it ("Field notes from this work"), most links
 *   first. The note chose the study; the study page only follows that link back.
 * - /services/ offers the notes that discuss the offers by their published names: one that names
 *   an offer in its title first, then most mentions. A note that names an offer once, in its
 *   closing call to action, is not about it.
 *
 * /api/case-studies.json (`fieldNotes`) and /api/field-notes.json (`caseStudies`) publish the same
 * links, and each note's BlogPosting names the studies it cites (`citation`), so a machine reads
 * the graph a person follows. Pure, so the pages, the endpoints and tests/note-links.test.ts
 * rank the same way.
 */

/** How many notes a case study and /services/ show; the endpoints list every one. */
export const NOTES_SHOWN = 3;

/** A note names an offer at least this often before /services/ offers it. */
export const SERVICE_MENTIONS_MIN = 2;

export interface LinkableNote {
  id: string;
  date: Date;
  /** The note's Markdown body, where its links and words are. */
  body: string;
}

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** How many times `body` links to /work/<studyId>/ (absolute or root-relative, any fragment). */
export function studyLinkCount(body: string, studyId: string): number {
  const link = new RegExp(`\\]\\((?:https://automancer\\.uk)?/work/${escape(studyId)}/?(?:#[^)\\s]*)?\\)`, 'g');
  return body.match(link)?.length ?? 0;
}

const byCountThenNewest = <T extends LinkableNote>(a: { n: T; c: number }, b: { n: T; c: number }): number =>
  b.c - a.c || b.n.date.valueOf() - a.n.date.valueOf() || a.n.id.localeCompare(b.n.id);

/** Every note that links to the study, most links first, then newest. */
export function notesCitingStudy<T extends LinkableNote>(studyId: string, notes: readonly T[]): T[] {
  return notes
    .map((n) => ({ n, c: studyLinkCount(n.body, studyId) }))
    .filter(({ c }) => c > 0)
    .sort(byCountThenNewest)
    .map(({ n }) => n);
}

/** The studies a note links to, in the order given (the /work order). */
export function studiesCitedBy<S extends { id: string }>(body: string, studies: readonly S[]): S[] {
  return studies.filter((s) => studyLinkCount(body, s.id) > 0);
}

/** How many times `body` names any of the offers by its published name. */
export function serviceMentionCount(body: string, serviceNames: readonly string[]): number {
  return serviceNames.reduce((sum, name) => sum + (body.match(new RegExp(escape(name), 'g'))?.length ?? 0), 0);
}

/**
 * The notes that discuss the offers by name: a note whose title names an offer first (it is about
 * that offer), then the most mentions in its title and body, then the newest.
 */
export function notesNamingServices<T extends LinkableNote & { title: string }>(notes: readonly T[], serviceNames: readonly string[]): T[] {
  return notes
    .map((n) => ({ n, t: serviceMentionCount(n.title, serviceNames), c: serviceMentionCount(`${n.title}\n${n.body}`, serviceNames) }))
    .filter(({ c }) => c >= SERVICE_MENTIONS_MIN)
    .sort((a, b) => Number(b.t > 0) - Number(a.t > 0) || byCountThenNewest(a, b))
    .map(({ n }) => n);
}
