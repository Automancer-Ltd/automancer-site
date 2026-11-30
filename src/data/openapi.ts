/**
 * OpenAPI 3.1 specification of the public JSON API — ONE builder, served at
 * /openapi.json (src/pages/openapi.json.ts).
 *
 * Sources are the same modules the endpoints themselves are generated from:
 *   - src/data/api.ts       — which endpoints exist (also renders
 *                             /api/index.json and /developers)
 *   - src/data/business.ts  — contact/legal facts (also renders the HTML
 *                             pages and every payload's business fields)
 *   - src/data/urls.ts      — canonical absolute URLs
 *
 * The document describes what ACTUALLY exists: GET endpoints only, no
 * parameters, no authentication, no side effects. Response schemas mirror
 * each endpoint's emitted payload shape (verified against the built output
 * by tests/developer-surface.test.ts) so an LLM can use them directly for
 * function calling.
 */
import { business } from './business';
import { build } from './build';
import { abs } from './urls';
import { API_ENDPOINTS } from './api';
import { DEPRECATION_POLICY, DEPRECATIONS } from './stability';

type JsonSchema = Record<string, unknown>;

/** Shorthand for a required, typed object property list. */
const obj = (
  properties: Record<string, JsonSchema>,
  opts: { required?: string[]; description?: string; additionalProperties?: boolean } = {}
): JsonSchema => ({
  type: 'object',
  ...(opts.description ? { description: opts.description } : {}),
  additionalProperties: opts.additionalProperties ?? false,
  properties,
  ...(opts.required ? { required: opts.required } : {}),
});

const str = (description?: string, extra: JsonSchema = {}): JsonSchema => ({
  type: 'string',
  ...(description ? { description } : {}),
  ...extra,
});

const dateTime = (description?: string): JsonSchema =>
  str(description, { format: 'date-time' });

const uri = (description?: string): JsonSchema => str(description, { format: 'uri' });

const emailSchema = (): JsonSchema => str(undefined, { format: 'email' });

/** String restricted to a fixed set of values. */
const oneOf = (...values: string[]): JsonSchema => str(undefined, { enum: values });

const strArray = (description?: string): JsonSchema => ({
  type: 'array',
  items: { type: 'string' },
  ...(description ? { description } : {}),
});

/** Every payload opens with these two provenance fields. */
const PROVENANCE_REQUIRED = ['schemaVersion', 'generatedAt'];

const schemas: Record<string, JsonSchema> = {
  ApiIndex: obj(
    {
      schemaVersion: str('Semver-ish version of this payload shape.'),
      name: str(),
      description: str(),
      url: uri(),
      generatedAt: dateTime('Build time — payloads change only at deploy.'),
      endpoints: {
        type: 'array',
        description: 'Every JSON endpoint on this site.',
        items: obj({ path: str(), description: str() }, { required: ['path', 'description'] }),
      },
      related: {
        type: 'array',
        description:
          'Related machine-readable surfaces that are not under /api/ (docs page, OpenAPI spec, plain-text guides, feeds, manifests).',
        items: obj({ path: str(), description: str() }, { required: ['path', 'description'] }),
      },
    },
    {
      required: [...PROVENANCE_REQUIRED, 'name', 'url', 'endpoints', 'related'],
      description: 'The /api/index.json discovery document.',
    }
  ),

  BusinessFacts: obj(
    {
      schemaVersion: str(),
      generatedAt: dateTime(),
      legalName: str('Registered company name.'),
      tradingName: str('Name the business trades under.'),
      companyNumber: str('Companies House registration number.'),
      placeOfRegistration: str('Jurisdiction of registration.'),
      icoRegistration: str("Information Commissioner's Office data-protection registration."),
      url: uri(),
      email: emailSchema(),
      phone: str('Human-formatted voicemail line; messages reach a person.'),
      phoneTel: str('E.164 form for tel: links.'),
      address: obj(
        {
          streetAddress: str(),
          addressLocality: str(),
          postalCode: str(),
          addressCountry: str('ISO 3166-1 alpha-2 country code.', { maxLength: 2 }),
        },
        { required: ['streetAddress', 'addressLocality', 'postalCode', 'addressCountry'] }
      ),
      areasServed: strArray(),
      description: str('One-paragraph description of the business.'),
    },
    {
      required: [
        ...PROVENANCE_REQUIRED,
        'legalName',
        'tradingName',
        'companyNumber',
        'placeOfRegistration',
        'icoRegistration',
        'url',
        'email',
        'phone',
        'phoneTel',
        'address',
        'areasServed',
        'description',
      ],
      description: 'The /api/business.json payload.',
    }
  ),

  ServicesResponse: obj(
    {
      schemaVersion: str(),
      generatedAt: dateTime(),
      currency: str('ISO 4217 currency code all prices use.', { enum: ['GBP'] }),
      note: str('Pricing caveat as published.'),
      services: {
        type: 'array',
        items: obj(
          {
            id: str('Stable kebab-case id derived from the service name.'),
            name: str(),
            description: str('One-line description. Scope is `includes`, the same bullets the /services page shows.'),
            includes: strArray(
              'The "What\'s included" bullets the /services page shows for this service, in that order.',
            ),
            priceFrom: { type: 'number', description: 'Published "from" price.' },
            priceCurrency: oneOf('GBP'),
            priceUnit: str('What the from-price buys one unit of.', {
              enum: ['project', 'month'],
            }),
            url: uri(),
          },
          {
            required: ['id', 'name', 'description', 'includes', 'priceFrom', 'priceCurrency', 'priceUnit', 'url'],
          }
        ),
      },
    },
    {
      required: [...PROVENANCE_REQUIRED, 'currency', 'services'],
      description: 'The /api/services.json payload.',
    }
  ),

  CaseStudiesResponse: obj(
    {
      schemaVersion: str(),
      generatedAt: dateTime(),
      count: { type: 'integer' },
      note: str(),
      caseStudies: {
        type: 'array',
        items: obj(
          {
            slug: str('URL slug — the same id used by /work/<slug>.'),
            title: str("The case study's name, as on its /work card and in its page <title>."),
            headline: str("The editorial heading shown as the case study page's h1."),
            description: str(),
            url: uri(),
            markdownUrl: uri(),
            datePublished: dateTime(),
            sector: str(),
            tags: strArray(),
            status: str('Delivery status as published (e.g. "Live in production").'),
            stats: {
              type: 'array',
              description: 'Headline numbers quoted in the case study.',
              items: obj(
                {
                  value: str(),
                  label: str(),
                  claims: strArray('Ids in /api/claims.json whose evidence backs this figure; empty when no registry entry does. The case study page quotes the same evidence lines under "Where these numbers come from".'),
                },
                { required: ['value', 'label', 'claims'] }
              ),
            },
            facts: {
              type: 'array',
              description: 'Figures the case study states outside its headline numbers (its introduction or its story), with the claims behind them. The page lists them under "Where these numbers come from" with the headline numbers.',
              items: obj(
                {
                  value: str(),
                  label: str(),
                  claims: strArray('Ids in /api/claims.json whose evidence backs this figure.'),
                },
                { required: ['value', 'label', 'claims'] }
              ),
            },
            fieldNotes: {
              type: 'array',
              description: 'The field notes that link to this case study, most links first. The page shows the first three under "Field notes from this work". Empty when no note links to it.',
              items: obj(
                {
                  slug: str('The note\'s fieldNotes[].slug in /api/field-notes.json.'),
                  title: str(),
                  url: uri(),
                },
                { required: ['slug', 'title', 'url'] }
              ),
            },
            body: str('Full body text as raw Markdown.'),
          },
          {
            required: [
              'slug',
              'title',
              'description',
              'url',
              'markdownUrl',
              'datePublished',
              'sector',
              'tags',
              'stats',
              'fieldNotes',
              'body',
            ],
          }
        ),
      },
    },
    {
      required: [...PROVENANCE_REQUIRED, 'count', 'caseStudies'],
      description: 'The /api/case-studies.json payload.',
    }
  ),

  ClaimsResponse: obj(
    {
      schemaVersion: str(),
      source: str(),
      claims: {
        type: 'array',
        items: obj({
          id: str('Stable claim id in the Automancer BD truth-layer registry.'),
          value: str(),
          evidenceRecord: str('Truth-layer evidence record path.'),
          registry: str('Truth-layer claims registry path.'),
          sourceQuote: str('Evidence quote recorded by the truth layer.'),
          evidenceUrl: str('The page and line where a person reads this quote: the claim\'s row under "Where these numbers come from" on the case study that shows it. Every page that shows the figure links there.', { format: 'uri' }),
        }, { required: ['id', 'value', 'evidenceRecord', 'registry', 'sourceQuote', 'evidenceUrl'] }),
      },
    },
    { required: ['schemaVersion', 'source', 'claims'], description: 'The /api/claims.json payload.' }
  ),

  FieldNotesResponse: obj(
    {
      schemaVersion: str(),
      generatedAt: dateTime(),
      count: { type: 'integer' },
      topics: {
        type: 'array',
        description: 'Subjects available in the Field Notes index, most notes first. General notes appear in fieldNotes only.',
        items: obj(
          {
            label: str('Subject shown on the site. Matches fieldNotes[].category.'),
            slug: str('URL slug of the subject filter.'),
            count: { type: 'integer', minimum: 1, description: 'Number of published notes on this subject.' },
            url: uri('Field Notes page with this subject selected in the browser.'),
            noteSlugs: strArray('Matching fieldNotes[].slug values, newest first.'),
          },
          { required: ['label', 'slug', 'count', 'url', 'noteSlugs'] }
        ),
      },
      fieldNotes: {
        type: 'array',
        items: obj(
          {
            slug: str('URL slug — the same id used by /field-notes/<slug>.'),
            title: str(),
            description: str(),
            url: uri(),
            markdownUrl: uri(),
            datePublished: dateTime(),
            author: str('Who wrote the note, as its byline says: always "An Automancer agent". The person who reviewed and published it is reviewedBy.'),
            reviewedBy: str('The person who reviewed the note before it was published, as its byline names them.'),
            publishedBy: str('The person who published the note, as its byline names them.'),
            byline: str('The sentence that ends the note on its page, saying who wrote, reviewed and published it.'),
            category: str('Editorial category; falls back to sector when uncategorised.'),
            tags: strArray(),
            claims: {
              type: 'array',
              description: 'The truth-layer claims this note states, in the order a reader meets them, each with the line a person reads for its evidence. The note links every one of them. Empty when it states none.',
              items: obj(
                {
                  id: str('Claim id, as in /api/claims.json.'),
                  evidenceUrl: uri('The same line as the claim\'s evidenceUrl in /api/claims.json.'),
                },
                { required: ['id', 'evidenceUrl'] }
              ),
            },
            caseStudies: {
              type: 'array',
              description: 'The case studies this note links to, in /work order: the work it was written from. Each lists the note in its fieldNotes. Empty when it links to none.',
              items: obj(
                {
                  slug: str('The study\'s caseStudies[].slug in /api/case-studies.json.'),
                  url: uri(),
                },
                { required: ['slug', 'url'] }
              ),
            },
            body: str('Full body text as raw Markdown.'),
          },
          {
            required: [
              'slug',
              'title',
              'description',
              'url',
              'markdownUrl',
              'datePublished',
              'author',
              'reviewedBy',
              'publishedBy',
              'byline',
              'tags',
              'claims',
              'caseStudies',
              'body',
            ],
          }
        ),
      },
    },
    {
      required: [...PROVENANCE_REQUIRED, 'count', 'topics', 'fieldNotes'],
      description: 'The /api/field-notes.json payload.',
    }
  ),

  PageInventoryResponse: obj(
    {
      schemaVersion: str(),
      generatedAt: dateTime(),
      count: { type: 'integer' },
      pages: {
        type: 'array',
        items: obj(
          {
            url: uri(),
            title: str(),
            description: str(),
            // Legal pages deliberately have no Markdown twin — null, not a URL.
            markdownUrl: {
              type: ['string', 'null'],
              format: 'uri',
              description: 'Markdown twin URL, or null where none is published.',
            },
            type: str('schema.org-flavoured page type (WebPage, CollectionPage, CaseStudy, …).'),
            lastModified: dateTime(
              'When the words on this page last changed on the live site. A deploy that changes no words keeps the date.'
            ),
            contentSha256: {
              type: 'string',
              pattern: '^[0-9a-f]{64}$',
              description:
                "SHA-256 (hex) of the page's title, description and visible main text. It changes exactly when lastModified moves, so an agent can tell whether a page it read before has changed.",
            },
          },
          {
            required: ['url', 'title', 'description', 'markdownUrl', 'type', 'lastModified', 'contentSha256'],
          }
        ),
      },
    },
    {
      required: [...PROVENANCE_REQUIRED, 'count', 'pages'],
      description: 'The /api/pages.json payload.',
    }
  ),

  // The stability and deprecation policy, as data. Declared here so the
  // promise an agent reads in /openapi.json is the same promise the payload
  // publishes — and so a field cannot be added to the policy without being
  // described to the machines that rely on it.
  StabilityPolicy: obj(
    {
      schemaVersion: str('Semver-ish version of this payload shape.'),
      generatedAt: dateTime('Build time — payloads change only at deploy.'),
      effectiveFrom: str('ISO date this policy took effect. A change here is a change of promise.'),
      url: uri('Where this document is served.'),
      summary: str(),
      versioning: obj(
        {
          scheme: oneOf('path-versioned'),
          currentVersion: { type: 'integer' },
          detail: str(),
        },
        { required: ['scheme', 'currentVersion', 'detail'] }
      ),
      stable: {
        type: 'array',
        description: 'What a machine may rely on between deploys. Changing one of these is breaking.',
        items: obj({ what: str(), detail: str() }, { required: ['what', 'detail'] }),
      },
      endpointPaths: strArray('Every endpoint path the promise covers.'),
      stableServiceIds: strArray('Published service ids that never change.'),
      additiveChanges: strArray('What may land at any deploy without notice.'),
      deprecation: obj(
        {
          minimumNoticeDays: { type: 'integer' },
          announcedIn: str(),
          procedure: strArray(),
          httpHeaders: str(),
        },
        { required: ['minimumNoticeDays', 'announcedIn', 'procedure', 'httpHeaders'] }
      ),
      deprecations: {
        type: 'array',
        description: 'Nothing published here is deprecated today; this is the list an agent polls.',
        items: obj(
          {
            path: str('The path going away.'),
            field: str('The narrower field, when the deprecation is smaller than a path.'),
            replacement: str('What to use instead.'),
            deprecatedOn: str('ISO date this entry was first published.'),
            sunset: str('ISO date the old path or field stops being served.'),
          },
          { required: ['path', 'replacement', 'deprecatedOn', 'sunset'] }
        ),
      },
      enforcement: obj(
        {
          detail: str('What is compared before a release, and what stops it.'),
          checkedAgainst: str('Which copy of the site each release is compared with, and when.'),
          limits: str('What the comparison does not catch, stated rather than implied.'),
          source: uri('The code that does the comparison.'),
        },
        {
          required: ['detail', 'checkedAgainst', 'limits', 'source'],
          description: 'How the promises above are held from one release to the next: each release is compared with the one agents are reading now.',
        }
      ),
      notPromised: strArray('What this site does not promise, stated rather than implied.'),
      contact: obj(
        { email: emailSchema(), url: uri(), note: str() },
        { required: ['email', 'url', 'note'] }
      ),
    },
    {
      required: [
        'schemaVersion',
        'generatedAt',
        'effectiveFrom',
        'url',
        'summary',
        'versioning',
        'stable',
        'endpointPaths',
        'stableServiceIds',
        'additiveChanges',
        'deprecation',
        'deprecations',
        'enforcement',
        'notPromised',
        'contact',
      ],
      description: 'The /api/stability.json payload.',
    }
  ),

  // The enquiry contract. agentCanComplete is the field an agent acts on:
  // only email is true, because the form needs a person to pass a browser
  // security check and the site will not describe a route it cannot honour.
  EnquiryContract: obj(
    {
      schemaVersion: str('Semver-ish version of this payload shape.'),
      generatedAt: dateTime('Build time — payloads change only at deploy.'),
      url: uri('Where this document is served.'),
      page: uri('The contact page a person uses.'),
      summary: str(),
      preferredRouteForAgents: str('The id of the route an agent should use.', { enum: ['email'] }),
      routes: {
        type: 'array',
        description: 'Every way to reach Waseem. Each reaches the same person.',
        items: obj(
          {
            id: oneOf('email', 'web-form', 'phone'),
            channel: oneOf('email', 'web-form', 'phone'),
            address: emailSchema(),
            number: str('The phone number, as a person dials it.'),
            url: str('A mailto:, tel: or https: URL for this route.'),
            agentCanComplete: { type: 'boolean', description: 'True only where an agent can finish the enquiry without a person.' },
            requires: strArray('What the route needs that an agent may not have.'),
            detail: str(),
          },
          { required: ['id', 'channel', 'url', 'agentCanComplete', 'detail'] }
        ),
      },
      fields: {
        type: 'array',
        description: 'What the /contact form asks for, in its order, with the same labels and limits.',
        items: obj(
          {
            id: str('The form control name; stable.'),
            label: str('The label a person reads on /contact.'),
            required: { type: 'boolean' },
            maxLength: { type: 'integer', description: 'The most characters the form accepts in this field.' },
            kind: oneOf('text', 'email', 'long-text', 'choice'),
            example: str('The example the form shows in the empty field.'),
            options: {
              type: 'array',
              description: 'For a choice: its answers, in the order the form shows them.',
              items: obj(
                {
                  value: str('The submitted value; a published service id, or not-sure.'),
                  label: str('The name a person reads.'),
                  price: str('The published from-price shown beside it, for a service.'),
                },
                { required: ['value', 'label'] }
              ),
            },
          },
          { required: ['id', 'label', 'required', 'maxLength', 'kind'] }
        ),
      },
      prefill: obj(
        {
          parameter: str('The /contact/ query parameter that picks an option on arrival.'),
          field: str('The field it fills.'),
          values: strArray('The values it accepts.'),
          example: uri('A /contact/ address with one option picked.'),
          detail: str(),
        },
        { required: ['parameter', 'field', 'values', 'example', 'detail'] }
      ),
      combinedMessage: obj(
        {
          fields: strArray('Field ids the form joins into one message.'),
          maxLength: { type: 'integer', description: 'The limit on the joined message.' },
          detail: str(),
        },
        { required: ['fields', 'maxLength', 'detail'] }
      ),
      email: obj(
        {
          to: emailSchema(),
          subject: str(),
          body: str('A plain-text body that asks the same questions as the form.'),
          mailto: str('The same email as a mailto: URL.'),
          detail: str(),
        },
        { required: ['to', 'subject', 'body', 'mailto', 'detail'] }
      ),
      responsePromise: str('The promise the contact page makes.'),
      whatHappensNext: {
        type: 'array',
        description: 'The steps /contact shows under “What happens next”, in order.',
        items: obj({ step: str(), detail: str() }, { required: ['step', 'detail'] }),
      },
      privacy: uri('The privacy notice that covers an enquiry.'),
    },
    {
      required: [
        ...PROVENANCE_REQUIRED,
        'url',
        'page',
        'summary',
        'preferredRouteForAgents',
        'routes',
        'fields',
        'combinedMessage',
        'email',
        'responsePromise',
        'whatHappensNext',
        'privacy',
      ],
      description: 'The /api/enquiry.json payload.',
    }
  ),

  ReleasesResponse: obj(
    {
      schemaVersion: str('Semver-ish version of this payload shape.'),
      generatedAt: dateTime('Build time — payloads change only at deploy.'),
      url: uri('Where this document is served.'),
      page: uri('The human page these releases are rendered on.'),
      count: { type: 'integer' },
      releases: {
        type: 'array',
        description: 'Newest first.',
        items: obj(
          {
            version: str('Stable release id, vYYYY.MM.DD.N; also its anchor on /releases.'),
            date: str('ISO date (YYYY-MM-DD) of the release.', { format: 'date' }),
            summary: str('The release notes’ opening paragraph.'),
            notes: str('The full release notes as raw Markdown.'),
            url: uri('This release on /releases.'),
          },
          { required: ['version', 'date', 'summary', 'notes', 'url'] }
        ),
      },
    },
    {
      required: [...PROVENANCE_REQUIRED, 'url', 'page', 'count', 'releases'],
      description: 'The /api/releases.json payload.',
    }
  ),
};

/** operationId -> component schema name for its 200 response. */
const RESPONSE_SCHEMA_BY_OPERATION: Record<string, string> = {
  getApiIndex: 'ApiIndex',
  getBusinessFacts: 'BusinessFacts',
  getServices: 'ServicesResponse',
  getCaseStudies: 'CaseStudiesResponse',
  getClaims: 'ClaimsResponse',
  getFieldNotes: 'FieldNotesResponse',
  getPageInventory: 'PageInventoryResponse',
  getStabilityPolicy: 'StabilityPolicy',
  getReleases: 'ReleasesResponse',
  getEnquiryContract: 'EnquiryContract',
};

/** RFC 9457 problem details, as ops/edge/worker.js returns them. */
const problemSchema = {
  type: 'object',
  description: 'RFC 9457 problem details.',
  properties: {
    type: { type: 'string', description: 'Always about:blank: the status code says what happened.' },
    title: { type: 'string', description: 'Short summary of the error.' },
    status: { type: 'integer', description: 'The HTTP status code.' },
    detail: { type: 'string', description: 'What went wrong and what to do next.' },
    instance: { type: 'string', description: 'The path that was requested.' },
    docs: { type: 'string', format: 'uri', description: 'The developer documentation.' },
  },
  required: ['type', 'title', 'status', 'detail'],
};

const problemResponse = (description: string) => ({
  description,
  content: { 'application/problem+json': { schema: { $ref: '#/components/schemas/Problem' } } },
});

/**
 * The full OpenAPI 3.1 document. Built fresh on every call so callers can
 * never share a mutated copy.
 */
export function openApiSpec() {
  const paths: Record<string, unknown> = {};

  for (const endpoint of API_ENDPOINTS) {
    paths[endpoint.path] = {
      get: {
        operationId: endpoint.operationId,
        summary: endpoint.summary,
        description: endpoint.description,
        tags: ['public-data'],
        // These endpoints take no parameters of any kind. Stated explicitly
        // so a function-calling client never invents arguments.
        parameters: [],
        security: [],
        responses: {
          '200': {
            description:
              'The current payload as static JSON, generated at build time. This site is read-only: only GET and HEAD exist; any other method answers 405 with the same problem body.',
            content: {
              'application/json': {
                schema: {
                  $ref: `#/components/schemas/${RESPONSE_SCHEMA_BY_OPERATION[endpoint.operationId]}`,
                },
              },
            },
          },
          '404': problemResponse(
            'No endpoint at this path: mistyped, or withdrawn after its sunset date (see /api/stability.json). Every live endpoint is listed at /api/index.json.'
          ),
          '5XX': problemResponse('The static host failed to answer. Retry after a short wait.'),
        },
      },
    };
  }

  return {
    openapi: '3.1.0',
    jsonSchemaDialect: 'https://json-schema.org/draft/2020-12/schema',
    info: {
      title: `${business.tradingName} public data API`,
      version: '1.0.0',
      summary: 'Read-only, key-free JSON facts about Automancer Ltd and its published work.',
      description:
        'Static JSON endpoints describing Automancer Ltd, a UK AI & workflow automation consultancy: business facts, services with published from-prices, case studies, field notes and a full page inventory.\n\n' +
        'Everything here is PUBLIC DATA requiring no authentication, no API key and no payment. The API is strictly READ-ONLY: only GET exists; there are no write operations, user accounts or tracking. All responses are generated at build time and change only at deploy, so they cache well.\n\n' +
        'Human-readable documentation: ' +
        business.url +
        '/developers — start there, or at ' +
        business.url +
        '/api/index.json for machine discovery.\n\n' +
        `Versioning and deprecation: this is version 1 of the API. A breaking change is published at a new versioned path (/api/v2/<name>.json) while the old path keeps its shape; a removal is announced in ${business.url}/api/stability.json \`deprecations\` at least ${DEPRECATION_POLICY.minimumNoticeDays} days before its sunset date. New fields and endpoints may be added at any deploy.`,
      contact: {
        name: business.tradingName,
        email: business.email,
        url: abs('/contact'),
      },
      termsOfService: abs('/terms'),
    },
    servers: [{ url: business.url, description: 'Production static site (GitHub Pages).' }],
    // Empty security requirement = the whole API is key-free and unauthenticated.
    security: [],
    tags: [
      {
        name: 'public-data',
        description: 'Public, static, unauthenticated facts about the business and its published content.',
      },
    ],
    paths,
    components: { schemas: { ...schemas, Problem: problemSchema } },
    'x-deprecation-policy': {
      url: `${business.url}/api/stability.json`,
      minimumNoticeDays: DEPRECATION_POLICY.minimumNoticeDays,
      procedure: DEPRECATION_POLICY.procedure,
      deprecations: DEPRECATIONS,
    },
    'x-generated-at': build.time.toISOString(),
    'x-markdown-twins': {
      description:
        'Every HTML content page is also available as clean Markdown at its own path plus ".md" (e.g. /about.md), served as text/markdown with YAML front matter.',
      index: abs('/index.md'),
    },
    externalDocs: {
      description: 'Developer & agent documentation — every surface this site offers, with examples.',
      url: abs('/developers'),
    },
    // The versioning and deprecation policy, one fetch away from the spec
    // itself. This host cannot send Deprecation/Sunset response headers, so a
    // published document is the announcement channel (and it says so).
    'x-stability-policy': {
      description:
        'What machines may rely on: the paths and service ids promised stable, what may change without notice, the versioning scheme and the deprecation list.',
      url: abs('/api/stability.json'),
    },
  };
}

/** Render the spec as the HTTP response /openapi.json serves. */
export function renderOpenApiSpec(): Response {
  return new Response(JSON.stringify(openApiSpec(), null, 2) + '\n', {
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

/** One top-level field of an endpoint's 200 response, as /developers lists it. */
export interface ResponseField {
  name: string;
  /** Plain-language type: "string", "date-time", "list of objects", "one of GBP"… */
  type: string;
  required: boolean;
  description?: string;
  /** The field names each object (or each list item) carries. */
  members?: string[];
}

function typeLabel(schema: JsonSchema): string {
  if (Array.isArray(schema.enum)) return `one of ${(schema.enum as string[]).join(', ')}`;
  if (schema.type === 'array') {
    const items = (schema.items ?? {}) as JsonSchema;
    const of = items.type === 'object' ? 'objects' : `${typeLabel(items)}s`;
    return `list of ${of}`;
  }
  if (schema.type === 'string' && schema.format === 'uri') return 'URL';
  if (schema.type === 'string' && typeof schema.format === 'string') return schema.format;
  return String(schema.type);
}

/**
 * The response fields of one operation, read from the same component schema
 * /openapi.json publishes, in its order, so the page and the spec cannot
 * disagree (tests/developer-surface.test.ts compares the built pair).
 */
export function responseFields(operationId: string): ResponseField[] {
  const schema = schemas[RESPONSE_SCHEMA_BY_OPERATION[operationId]];
  if (!schema) throw new Error(`No response schema for ${operationId}`);
  const required = new Set((schema.required ?? []) as string[]);
  return Object.entries(schema.properties as Record<string, JsonSchema>).map(([name, field]) => {
    const inner = (field.type === 'array' ? field.items : field) as JsonSchema | undefined;
    const members = inner?.type === 'object' ? Object.keys((inner.properties ?? {}) as object) : [];
    return {
      name,
      type: typeLabel(field),
      required: required.has(name),
      ...(typeof field.description === 'string' ? { description: field.description } : {}),
      ...(members.length ? { members } : {}),
    };
  });
}
