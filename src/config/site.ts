/**
 * Site-wide runtime configuration: the live intake endpoint, its field limits,
 * the visitor copy for its error codes and the Turnstile site key.
 */

/**
 * Contact form submission target — the finalised AUTD lead-intake endpoint.
 *
 * NO third-party form processors (Formspree, Netlify Forms, Basin, etc.).
 * The previous site posted to Formspree; that is deliberately replaced. This
 * endpoint owns contact-form ingestion end to end.
 *
 * Contract (see src/scripts/contact-form.ts for the client implementation):
 *   POST application/json, no credentials.
 *   Body: { name, email, company?, message, turnstileToken, website }
 *         `website` is a honeypot — must submit empty.
 *   Responses: 200 {ok:true}; any other status carries a MACHINE CODE in
 *              `error`. The codes and the copy a visitor sees for each are
 *              defined once in LEAD_ERROR_COPY below — that map IS the
 *              documentation, so there is one place to be wrong instead of a
 *              prose list here that silently goes stale when the API changes.
 *
 * NOTE: the API CORS origin is locked to https://automancer.uk, so live
 * submissions only succeed from the production origin — local `astro dev`
 * / preview will hit a CORS wall (expected), and the form degrades to the
 * mailto fallback there.
 */
/**
 * Machine code -> copy a human wrote FOR A VISITOR.
 *
 * The lead API returns a bare code in `error` (turnstile_failed,
 * rate_limited, ...). Those are machine-readable BY DESIGN and it should keep
 * sending them — but a code is not user-facing copy, and rendering one
 * verbatim shows a visitor "turnstile_failed". This map is where the words a
 * person reads are decided, on the site, by us.
 *
 * ALLOWLIST, deliberately: a code we do not recognise falls through to
 * `LEAD_ERROR_FALLBACK`. We never surface a string that merely ARRIVED — that
 * is how an internal identifier or a provider error reaches a visitor.
 *
 * Adding a code here is the ONLY thing needed when the API grows a new one.
 * Until then an unknown code still gets honest copy and a working way to reach
 * us, rather than a dead end.
 */
export const LEAD_ERROR_COPY: Record<string, string> = {
  turnstile_failed:
    'The security check did not go through. Please complete it again and resend.',
  turnstile_unavailable:
    'Our security check could not be reached just now — that is our side, not yours.',
  server_misconfigured:
    'Something is misconfigured on our side, so your message did not reach us. This is not anything you did.',
  origin_not_allowed:
    'This form could not submit from where it is being viewed. That is a fault on our side.',
  rate_limited:
    'That is a lot of sending in a short time. Give it a moment and try once more.',
};

/**
 * Used for any code NOT in the allowlist, and whenever the API sends no code.
 * Always paired with the direct email route by the caller, so a visitor is
 * never left without a way through.
 */
export const LEAD_ERROR_FALLBACK =
  'Something went wrong on our end and your message did not reach us.';

export const ENDPOINT_URL = 'https://api.automancer.uk/api/lead';

/** Client-side field limits, mirrored from the intake endpoint's validation. */
export const FIELD_LIMITS = {
  name: 200,
  email: 254,
  company: 200,
  message: 5000,
} as const;

/**
 * The reply address the intake endpoint accepts, mirrored from its validation (isValidEmail in
 * automancer-api convex/leadIntake.ts): one @, no spaces, and a dotted domain whose last part has
 * two or more characters. A browser's own email check passes `jane@gmail`, a missing ".com" the
 * endpoint refuses with a 400, so the form checks this shape before it sends (t29520).
 */
export const REPLY_ADDRESS_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/**
 * Cloudflare Turnstile site key for the contact form widget
 * (widget "automancer.uk lead form" in the Automancer Cloudflare account, managed mode,
 * domain automancer.uk).
 * Site keys are public by design; the paired secret is TURNSTILE_SECRET in
 * the AUTD Convex deployment. The widget runs only in the security check frame
 * (CHECK_SITE_KEY in ops/edge/worker.js, which tests/edge-worker.test.ts holds
 * equal to this), never in a page of the site.
 */
export const TURNSTILE_SITE_KEY = '0x4AAAAAAFillry1PYXs0p-E';
/**
 * The contact form's security check: one page on a host of its own, served by the
 * edge Worker (securityCheck() in ops/edge/worker.js, t27305). Cloudflare's script
 * runs there, on another origin, so it can never read the form; the frame sends
 * the form only its state and the token.
 */
export const SECURITY_CHECK_URL = 'https://check.automancer.uk/';
