/**
 * schema.org JSON-LD node builders — one @graph per page.
 *
 * Rules enforced here (docs/AGENT-READINESS.md, section D):
 *   - Every @id is an absolute URL derived from business.url / the page URL,
 *     so nodes cross-reference with @id instead of duplicating facts.
 *   - Nothing is asserted that src/data/business.ts and real content do not
 *     support: no aggregateRating, no review, no invented sameAs, no
 *     priceValidUntil. Omit rather than guess.
 */
import { business, services } from './business';
import { noteByline } from './byline';
import { pagePath } from './urls';

const ORG_ID = `${business.url}/#organization`;
/** The company's public Companies House record (checked 21 October 2026). */
const COMPANIES_HOUSE_URL = 'https://find-and-update.company-information.service.gov.uk/company/17060907';
const SITE_ID = `${business.url}/#website`;

/** The founder Person node — referenced by @id from org, articles, notes. */
export function founderNode() {
  return {
    '@type': 'Person',
    '@id': `${business.url}/about/#waseem-ilyas`,
    name: 'Waseem Ilyas',
    jobTitle: 'Founder and sole director',
    description:
      'Engineer who founded Automancer Ltd to give small businesses the same automation leverage as big firms; makes every decision and takes every call.',
    url: `${business.url}/about/`,
  };
}

/** The canonical Organization + ProfessionalService node, shared by every page's @graph. */
export function organizationNode() {
  return {
    '@type': ['Organization', 'ProfessionalService'],
    '@id': ORG_ID,
    name: business.tradingName,
    legalName: business.legalName,
    url: business.url,
    description: business.description,
    email: business.email,
    telephone: business.phoneTel,
    image: `${business.url}/assets/images/logo.svg`,
    logo: {
      '@type': 'ImageObject',
      url: `${business.url}/assets/images/logo.svg`,
    },
    address: {
      '@type': 'PostalAddress',
      streetAddress: business.address.streetAddress,
      addressLocality: business.address.addressLocality,
      postalCode: business.address.postalCode,
      addressCountry: business.address.addressCountry,
    },
    areaServed: business.areasServed,
    contactPoint: {
      '@type': 'ContactPoint',
      contactType: 'customer support',
      email: business.email,
      telephone: business.phoneTel,
      availableLanguage: ['en-GB'],
    },
    // The Companies House record is the one verified profile. VAT number and
    // social profiles are not published anywhere verified, so no taxID and no
    // other sameAs. Add only when a real profile exists.
    sameAs: [COMPANIES_HOUSE_URL],
    founder: { '@id': founderNode()['@id'] },
  };
}

export function websiteNode() {
  return {
    '@type': 'WebSite',
    '@id': SITE_ID,
    url: business.url,
    name: business.tradingName,
    description: business.description,
    publisher: { '@id': ORG_ID },
    inLanguage: 'en-GB',
    // No potentialAction SearchAction: the site has no search feature.
  };
}

/** Published service prices for agents; generated from the same source as /services and /api/services.json. */
export function serviceCatalogNode() {
  return {
    '@type': 'Service',
    '@id': `${business.url}/services/#service`,
    name: `${business.tradingName} — AI & workflow automation services`,
    description:
      'Automation audits, workflow implementation, custom AI systems and ongoing operations support for UK small businesses.',
    provider: { '@id': ORG_ID },
    areaServed: business.areasServed,
    hasOfferCatalog: {
      '@type': 'OfferCatalog',
      '@id': `${business.url}/services/#offer-catalog`,
      name: 'Services and published from-prices (GBP, excluding VAT)',
      // A from-price is the lowest a service costs, not its price: schema.org's minPrice says
      // that, where price told a machine "£450" for what the page calls "from £450" (t29077).
      itemListElement: services.map((service) => ({
        '@type': 'Offer',
        '@id': `${business.url}/services/#offer-${service.id}`,
        name: service.name,
        description: service.description,
        itemOffered: {
          '@type': 'Service',
          name: service.name,
          description: service.description,
          provider: { '@id': ORG_ID },
        },
        priceSpecification:
          service.priceUnit === 'month'
            ? {
                '@type': 'UnitPriceSpecification',
                minPrice: service.priceFrom,
                priceCurrency: 'GBP',
                description: 'Published from-price, excluding VAT.',
                billingIncrement: 1,
                unitCode: 'MON',
              }
            : {
                '@type': 'PriceSpecification',
                minPrice: service.priceFrom,
                priceCurrency: 'GBP',
                description: 'Published from-price, excluding VAT.',
              },
      })),
    },
  };
}

/**
 * The sections a page can sit under, named as the site's navigation names them. A page in one
 * of them (a case study, a field note) has that section between Home and itself.
 */
const BREADCRUMB_SECTIONS: readonly { path: string; name: string }[] = [
  { path: '/work/', name: 'Work' },
  { path: '/field-notes/', name: 'Field Notes' },
];

/**
 * Where a page sits on the site, as a schema.org BreadcrumbList (t28281): Home, its section if it
 * has one, then the page under its own title. Search engines show the trail in place of the bare
 * URL; an agent reads the same hierarchy the navigation shows. Home and the 404 page have none.
 */
export function breadcrumbNode(path: string, title: string) {
  const own = pagePath(path);
  if (own === '/' || own === '/404/') return undefined;
  const url = new URL(own, business.url).toString();
  const section = BREADCRUMB_SECTIONS.find((s) => own !== s.path && own.startsWith(s.path));
  const trail = [{ name: 'Home', path: '/' }, ...(section ? [section] : []), { name: title, path: own }];
  return {
    '@type': 'BreadcrumbList',
    '@id': `${url}#breadcrumb`,
    itemListElement: trail.map((crumb, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: crumb.name,
      item: new URL(crumb.path, business.url).toString(),
    })),
  };
}

/** A person a page names, by @id when it is the founder the graph already describes. */
function personRef(name: string) {
  return name === founderNode().name ? { '@id': founderNode()['@id'] } : { '@type': 'Person', name };
}

export function webPageNode(opts: { path: string; title: string; description: string; type?: string; datePublished?: string; dateModified?: string; image?: string; imageAlt?: string; reviewedBy?: string }) {
  const url = new URL(pagePath(opts.path), business.url).toString();
  // The page's share card, the same picture og:image names.
  const image = opts.image
    ? {
        primaryImageOfPage: {
          '@type': 'ImageObject',
          url: new URL(opts.image, business.url).toString(),
          width: 1200,
          height: 630,
          ...(opts.imageAlt ? { caption: opts.imageAlt } : {}),
        },
      }
    : {};
  return {
    '@type': opts.type ?? 'WebPage',
    '@id': `${url}#webpage`,
    url,
    name: opts.title,
    description: opts.description,
    isPartOf: { '@id': SITE_ID },
    about: { '@id': ORG_ID },
    inLanguage: 'en-GB',
    ...(opts.datePublished ? { datePublished: opts.datePublished } : {}),
    ...(opts.dateModified ? { dateModified: opts.dateModified } : {}),
    ...(breadcrumbNode(opts.path, opts.title) ? { breadcrumb: { '@id': `${url}#breadcrumb` } } : {}),
    // The person the page says reviewed it (a field note's byline, t29077).
    ...(opts.reviewedBy ? { reviewedBy: personRef(opts.reviewedBy) } : {}),
    ...image,
  };
}

const wordCount = (body: string | undefined): number =>
  (body ?? '').split(/\s+/).filter(Boolean).length;

export interface ArticleNodeOpts {
  path: string;
  title: string;
  description: string;
  date: Date;
  /** The person who reviewed and published the note (its front matter `author`). */
  author: string;
  body?: string;
  articleSection?: string;
  /** Root-relative path of the note's share card (src/data/share-cards.ts). */
  image: string;
  /** The case studies the note links to (src/data/note-links.ts, t29908): page path and title. */
  cites?: readonly { path: string; title: string }[];
}

/**
 * BlogPosting node for field notes. The page's byline says an Automancer agent wrote the note and
 * a person reviewed and published it (src/data/byline.ts), so the author is the company whose agent
 * wrote it, the WebPage names the reviewer (reviewedBy), and creditText carries the byline in the
 * page's words. Before t29077 the graph named the reviewer as the author.
 */
export function articleNode(opts: ArticleNodeOpts) {
  const url = new URL(pagePath(opts.path), business.url).toString();
  const reviewer = opts.author || founderNode().name;
  return {
    '@type': 'BlogPosting',
    '@id': `${url}#article`,
    headline: opts.title,
    description: opts.description,
    url,
    mainEntityOfPage: { '@id': `${url}#webpage` },
    inLanguage: 'en-GB',
    datePublished: opts.date.toISOString(),
    wordCount: wordCount(opts.body),
    image: `${business.url}${opts.image}`,
    author: { '@id': ORG_ID },
    creditText: noteByline(reviewer),
    publisher: { '@id': ORG_ID },
    ...(opts.articleSection ? { articleSection: [opts.articleSection] } : {}),
    // The work the note was written from: each case study, by the title and address its own page
    // publishes (its Article node is caseStudyNode, on that page).
    ...(opts.cites?.length
      ? { citation: opts.cites.map((study) => ({
          '@type': 'Article',
          headline: study.title,
          url: new URL(pagePath(study.path), business.url).toString(),
        })) }
      : {}),
  };
}

export interface CaseStudyNodeOpts {
  path: string;
  title: string;
  description: string;
  /** The study's date, the `datePublished` /api/case-studies.json gives. */
  date: Date;
  sector: string;
  /** Root-relative path of the study's share card (src/data/share-cards.ts). */
  image: string;
}

/**
 * Article node for a case study (t28281): before it a study's graph said only "a web page", so
 * neither a search engine nor an agent could tell a write-up of delivered work from any other
 * page. Every value is one the page or /api/case-studies.json already publishes.
 */
export function caseStudyNode(opts: CaseStudyNodeOpts) {
  const url = new URL(pagePath(opts.path), business.url).toString();
  return {
    '@type': 'Article',
    '@id': `${url}#case-study`,
    headline: opts.title,
    description: opts.description,
    url,
    mainEntityOfPage: { '@id': `${url}#webpage` },
    inLanguage: 'en-GB',
    datePublished: opts.date.toISOString(),
    image: `${business.url}${opts.image}`,
    // No author: a study carries no byline, so the graph names none. The company publishes it.
    publisher: { '@id': ORG_ID },
    articleSection: ['Case study', opts.sector],
  };
}
