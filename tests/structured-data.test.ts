/**
 * Where a page sits, and what a case study is, in the JSON-LD every page carries (t28281).
 *
 * A search engine shows a page's BreadcrumbList as the trail above its result (Home › Work ›
 * the study) in place of the bare URL, and an agent reads the same hierarchy the navigation
 * shows. So every page but home and the 404 names its trail; each step is a page the site
 * serves, named as the navigation or the page itself names it. A case study is an Article whose
 * headline, description, date and picture are the ones its page and /api/case-studies.json
 * already publish.
 */
import { describe, expect, it } from 'vitest';
import { SITE_URL, contentPages, readDistFile, type BuiltPage } from './support/dist';

type Node = Record<string, unknown>;
const graphOf = (page: BuiltPage): Node[] =>
  page.doc
    .querySelectorAll('script[type="application/ld+json"]')
    .map((s) => JSON.parse(s.text) as { '@graph'?: Node[] })
    .flatMap((g) => g['@graph'] ?? []);
const ofType = (page: BuiltPage, type: string) => graphOf(page).filter((n) => [n['@type']].flat().includes(type));
const meta = (page: BuiltPage, selector: string) => page.doc.querySelector(selector)?.getAttribute('content') ?? '';
const canonical = (page: BuiltPage) => page.doc.querySelector('link[rel="canonical"]')?.getAttribute('href') ?? '';

const pages = contentPages();
const sitemapUrls = [...(readDistFile('sitemap-0.xml') ?? '').matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
/** The navigation's own names for its links: the trail names a section the way the menu does. */
const navNames = new Map(
  pages
    .find((p) => p.route === '/')!
    .doc.querySelectorAll('header nav a[href]')
    .map((a) => [a.getAttribute('href')!, a.text.trim().replace(/\s+/g, ' ')] as const)
);

describe('every page below home names where it sits (BreadcrumbList)', () => {
  it('covers every sitemap page but home', () => {
    expect(sitemapUrls.length).toBeGreaterThan(30);
    const withTrail = pages.filter((p) => ofType(p, 'BreadcrumbList').length === 1).map((p) => canonical(p));
    expect(sitemapUrls.filter((u) => u !== `${SITE_URL}/` && !withTrail.includes(u))).toEqual([]);
    expect(ofType(pages.find((p) => p.route === '/')!, 'BreadcrumbList')).toEqual([]);
  });

  for (const page of pages.filter((p) => p.route !== '/')) {
    it(`${page.route}: Home, its section, then itself, each a page the site serves`, () => {
      const [trail] = ofType(page, 'BreadcrumbList');
      const [webPage] = graphOf(page).filter((n) => String(n['@id']).endsWith('#webpage'));
      expect(trail, 'no BreadcrumbList').toBeTruthy();
      expect(webPage.breadcrumb).toEqual({ '@id': trail['@id'] });
      const items = trail.itemListElement as { position: number; name: string; item: string }[];
      expect(items.map((i) => i.position)).toEqual(items.map((_, i) => i + 1));
      expect(items[0]).toMatchObject({ name: 'Home', item: `${SITE_URL}/` });
      expect(items.at(-1)).toMatchObject({ name: webPage.name, item: canonical(page) });
      const section = page.route.match(/^(\/(?:work|field-notes)\/)[^/]+\/$/)?.[1];
      expect(items.length).toBe(section ? 3 : 2);
      if (section) expect(items[1]).toEqual({ '@type': 'ListItem', position: 2, name: navNames.get(section), item: `${SITE_URL}${section}` });
      for (const { item } of items) expect(sitemapUrls, `${item} is not a page the sitemap lists`).toContain(item);
    });
  }
});

describe('a case study is an Article with the facts its page publishes', () => {
  const api = JSON.parse(readDistFile('api/case-studies.json') ?? '{"caseStudies":[]}') as { caseStudies: { url: string; title: string; description: string; datePublished: string; sector: string }[] };
  const studies = pages.filter((p) => /^\/work\/[^/]+\/$/.test(p.route));

  it('covers every case study', () => {
    expect(studies.length).toBe(api.caseStudies.length);
    expect(studies.length).toBeGreaterThanOrEqual(4);
  });

  for (const page of studies) {
    it(`${page.route}`, () => {
      const [article, ...extra] = ofType(page, 'Article');
      expect(extra).toEqual([]);
      const listed = api.caseStudies.find((s) => s.url === canonical(page))!;
      expect(listed, 'not in /api/case-studies.json').toBeTruthy();
      expect(article).toMatchObject({
        headline: listed.title,
        description: listed.description,
        url: canonical(page),
        datePublished: listed.datePublished,
        image: meta(page, 'meta[property="og:image"]'),
        mainEntityOfPage: { '@id': `${canonical(page)}#webpage` },
        articleSection: ['Case study', listed.sector],
      });
      expect(article, 'a study has no byline, so the graph names no author').not.toHaveProperty('author');
    });
  }
});
