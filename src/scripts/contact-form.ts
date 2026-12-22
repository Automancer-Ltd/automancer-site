/**
 * The enquiry form on /contact/: the site's one way for a visitor to send us something.
 *
 * The page ships the form hidden with Send disabled and shows a "please email" line instead, so a
 * visitor without this script never posts an enquiry to GitHub Pages and loses it. This module
 * takes over: it validates against the intake endpoint's own limits, posts JSON to ENDPOINT_URL
 * (no credentials), and shows only our own copy for an error (LEAD_ERROR_COPY: the API's machine
 * codes never reach the screen, tests/contact-errors.test.ts). Whenever the enquiry cannot be
 * delivered it opens the recovery block: the email route, carrying the chosen service, and a Copy
 * button for the draft.
 *
 * The security check (Cloudflare Turnstile) runs in a frame on its own origin, SECURITY_CHECK_URL
 * (t27305), so Cloudflare's script never runs in this page and cannot read the form. The frame
 * loads, hidden, only when someone uses the form, and draws the widget in a typing pause
 * (t24160). It tells this page only its state and the token, by postMessage; anything else, or
 * anything from another window or origin, is ignored. Its sandbox lets it run, keep its own
 * origin and open Cloudflare's links in a new tab, never navigate this page.
 *
 * The page-specific facts (the address, the draft's field labels, the service names) come from
 * the form's data-enquiry attribute, written by contact.astro from src/data/enquiry.ts; the
 * endpoint, limits and error copy are imported from src/config/site.ts, which imports nothing.
 * Astro bundles this module into the page itself (it imports nothing at run time), and its CSP
 * hash is added to the page's policy, as before.
 */
import { securityCheck } from './security-check';
import {
  ENDPOINT_URL, FIELD_LIMITS, LEAD_ERROR_COPY, LEAD_ERROR_FALLBACK, REPLY_ADDRESS_SHAPE, SECURITY_CHECK_URL,
} from '../config/site';

/** What contact.astro writes into the form's data-enquiry attribute. */
export interface EnquiryPageData {
  /** The address the email route writes to. */
  email: string;
  /** The `?service=` parameter that picks a service on arrival. */
  serviceParam: string;
  /** The draft's fields in the form's order: each control's name and its label. */
  fields: readonly { id: string; label: string }[];
  /** The services the form offers: each radio's value and the name a person reads. */
  services: readonly { value: string; label: string }[];
}

/** What the security check frame says (securityCheck() in ops/edge/worker.js). */
interface CheckMessage {
  securityCheck?: unknown;
  token?: unknown;
}

const CHECK_ORIGIN = new URL(SECURITY_CHECK_URL).origin;
// Run scripts at its own origin and open Cloudflare's privacy and help links in a new tab;
// no navigating this page, no forms, no downloads.
const CHECK_SANDBOX = 'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox';

declare global {
  interface Document {
    /** True while Chromium prerenders the page (Speculation Rules, BaseLayout.astro). */
    readonly prerendering?: boolean;
  }
}

/** The lead API's error body: `error` is a machine code, never shown as it is. */
interface ApiAnswer {
  ok?: unknown;
  error?: unknown;
  retryAfterMs?: unknown;
}

const SECURITY_CHECK_COPY = 'The security check could not load.';
const NAME_MISSING = 'Please add your name.';
const EMAIL_INVALID = 'Please add a valid email so Waseem can reply.';
const TIME_SINK_MISSING = 'Tell us what’s eating your week — even a sentence helps.';
const COMPANY_TOO_LONG = `Business name is a bit long — under ${FIELD_LIMITS.company} characters, please.`;
const SEND_LABEL = 'Send it to Waseem';

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} is missing from /contact/`);
  return el as T;
}

/**
 * The field a 400 from the intake endpoint refused, or null. Its validation errors open with the
 * field they are about ("email is not a valid address", "name is required"): the words are only
 * read to choose the field, never shown, so the visitor sees our own copy beside the right box.
 */
function refusedField(answer: ApiAnswer): string | null {
  return typeof answer.error === 'string' ? (/^(name|email|company|message) /.exec(answer.error)?.[1] ?? null) : null;
}

/** Only our own error copy, even when the API sends an unknown code or none. */
function copyFor(answer: ApiAnswer | null, ourDefault?: string): string {
  const code = typeof answer?.error === 'string' ? answer.error : null;
  if (code !== null && Object.hasOwn(LEAD_ERROR_COPY, code)) return LEAD_ERROR_COPY[code]!;
  return ourDefault || LEAD_ERROR_FALLBACK;
}

/** True when the browser itself filled `el` from the visitor's saved details. */
function autofilled(el: Element): boolean {
  for (const state of [':autofill', ':-webkit-autofill']) {
    try {
      if (el.matches(state)) return true;
    } catch {
      // A browser that does not know this state name throws; try the next.
    }
  }
  return false;
}

/**
 * What the honeypot sends as the API's `website`. A person leaves it empty and a bot fills it; the
 * API answers a filled one with a fake success and drops the enquiry. A browser's own autofill can
 * fill it too, and a bot cannot make the browser do that, so an autofilled trap is a person: send
 * it empty, or their enquiry is lost behind a "sent" confirmation (t30551).
 */
function trapValue(trap: HTMLInputElement | HTMLTextAreaElement): string {
  return autofilled(trap) ? '' : trap.value;
}

async function answerOf(res: Response): Promise<ApiAnswer> {
  const body: unknown = await res.json().catch(() => ({}));
  return body !== null && typeof body === 'object' ? (body as ApiAnswer) : {};
}

function start(form: HTMLFormElement): void {
  const page = JSON.parse(form.dataset.enquiry ?? '') as EnquiryPageData;
  const control = (name: string) => form.elements.namedItem(name) as HTMLInputElement | HTMLTextAreaElement;
  const errEl = byId('form-error');
  const confirmEl = byId('form-confirm');
  const recovery = byId('form-recovery');
  const submitBtn = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const submitLabel = submitBtn.querySelector('span')!;
  const carried = byId('service-carried');
  const optionalDetails = byId<HTMLDetailsElement>('optional-details');
  const optionalService = byId('optional-service');
  const servicePick = byId<HTMLFieldSetElement>('service-pick');
  const serviceRadios = Array.from(form.querySelectorAll<HTMLInputElement>('input[name="service"]'));
  const slot = form.querySelector<HTMLElement>('.turnstile-slot');
  const fieldControls = ['name', 'email', 'company', 'time_sink', 'team_size', 'extra'].map(control);

  function showError(msg: string): void {
    errEl.textContent = msg;
    errEl.hidden = false;
  }
  function showDeliveryError(msg: string): void {
    showError(msg);
    // The email route carries the chosen service in its subject.
    const chosen = chosenService();
    byId<HTMLAnchorElement>('email-enquiry').href =
      `mailto:${page.email}${chosen ? `?subject=${encodeURIComponent(`Enquiry: ${chosen.label}`)}` : ''}`;
    recovery.hidden = false;
  }
  function clearError(): void {
    errEl.hidden = true;
    errEl.textContent = '';
    for (const el of fieldControls) {
      el.removeAttribute('aria-invalid');
      el.removeAttribute('aria-describedby');
    }
  }
  // Validation failure: name the field, move focus onto it, and scroll it into
  // view. At 375 the error sits above Send while #name is off-screen.
  function failField(field: HTMLElement | null, msg: string): void {
    showError(msg);
    if (!field) return;
    if (optionalDetails.contains(field)) optionalDetails.open = true;
    field.setAttribute('aria-invalid', 'true');
    field.setAttribute('aria-describedby', 'form-error');
    field.focus();
    field.scrollIntoView({ block: 'center' });
  }

  // Offer fragments let every offer share the same HTTP cache entry. After
  // arrival use the published query address, so reloads and shares keep the
  // choice even if the visitor has followed another anchor in the form.
  function chosenService(): EnquiryPageData['services'][number] | null {
    const checked = serviceRadios.find((r) => r.checked);
    return checked ? (page.services.find((o) => o.value === checked.value) ?? null) : null;
  }
  function showCarried(): void {
    const chosen = chosenService();
    if (!chosen) {
      carried.hidden = true;
      return;
    }
    carried.querySelector('[data-service-name]')!.textContent = chosen.label;
    carried.hidden = false;
  }
  function selectArrivingService(): void {
    const url = new URL(location.href);
    const param = page.serviceParam;
    const offer = url.hash.startsWith(`#${param}=`) ? new URLSearchParams(url.hash.slice(1)).get(param) : null;
    const wanted = url.searchParams.get(param) ?? offer;
    const arrived = serviceRadios.find((r) => r.value === wanted);
    if (!arrived) return;
    arrived.checked = true;
    showCarried();
    if (offer !== null) {
      url.hash = '';
      url.searchParams.set(param, arrived.value);
      history.replaceState(history.state, '', url.pathname + url.search);
    }
  }
  // Chrome may activate a prerender with a different fragment than it
  // started with. Read the address the visitor actually opened.
  if (document.prerendering) document.addEventListener('prerenderingchange', selectArrivingService, { once: true });
  else selectArrivingService();
  servicePick.addEventListener('change', () => {
    const chosen = chosenService();
    if (!carried.hidden) showCarried();
    else optionalService.textContent = chosen?.label ?? '';
    const url = new URL(location.href);
    if (chosen) url.searchParams.set(page.serviceParam, chosen.value);
    else url.searchParams.delete(page.serviceParam);
    history.replaceState(history.state, '', url.pathname + url.search + url.hash);
  });
  carried.querySelector('a')!.addEventListener('click', (event) => {
    event.preventDefault();
    optionalDetails.open = true;
    const target = serviceRadios.find((r) => r.checked) ?? serviceRadios[0];
    servicePick.scrollIntoView({
      block: 'center',
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    });
    target?.focus({ preventScroll: true });
  });

  byId('copy-enquiry').addEventListener('click', () => {
    copyEnquiry().catch(() => {
      byId('copy-enquiry-status').textContent = 'The enquiry could not be copied.';
    });
  });

  async function copyEnquiry() {
    const status = byId('copy-enquiry-status');
    const draftField = byId('enquiry-draft-field');
    const values = new FormData(form);
    const text = page.fields
      .flatMap((field) => {
        const entry = values.get(field.id);
        const value = field.id === 'service' ? chosenService()?.label : typeof entry === 'string' ? entry.trim() : '';
        return value ? [`${field.label}\n${value}`] : [];
      })
      .join('\n\n');
    if (!text) {
      status.textContent = 'There is nothing to copy yet.';
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      draftField.hidden = true;
      status.textContent = 'Copied. Paste your enquiry into your email.';
    } catch {
      const draft = byId<HTMLTextAreaElement>('enquiry-draft');
      status.textContent = 'Select and copy your enquiry below.';
      draft.value = text;
      draftField.hidden = false;
      draft.focus();
      draft.select();
    }
  }

  // A reader may be here for the phone number. Start the check only when
  // someone uses the form, early enough to run while they fill it in.
  let check = securityCheck.initialState;
  let turnstileLoadTimer: ReturnType<typeof setTimeout> | undefined;
  let turnstileRenderTimer: ReturnType<typeof setTimeout> | undefined;
  let lastInputAt = 0;
  let checkFrame: HTMLIFrameElement | null = null;

  function step(event: Parameters<typeof securityCheck.transition>[1]) {
    const previous = check;
    [check] = securityCheck.transition(check, event);
    if (previous.context.resume && !check.context.resume) {
      previous.context.resume(event.type === 'edit' ? null : check.context.token);
    }
    return check !== previous;
  }

  function submitToken(): Promise<string | null> {
    return new Promise(resolve => {
      const timer = setTimeout(() => step({ type: 'timeout' }), 8_000);
      const resume = (token: string | null) => {
        clearTimeout(timer);
        resolve(token);
      };
      if (!step({ type: 'submit', resume })) resume(null);
      else if (check.value === 'sending') resume(check.context.token);
    });
  }

  function askCheck(securityCheck: 'render' | 'reset'): void {
    checkFrame?.contentWindow?.postMessage({ securityCheck }, CHECK_ORIGIN);
  }
  function securityCheckUnavailable(): void {
    clearTimeout(turnstileLoadTimer);
    clearTimeout(turnstileRenderTimer);
    if (!step({ type: 'error' })) return;
    showDeliveryError(SECURITY_CHECK_COPY);
  }
  function resetTurnstile(): void {
    step({ type: 'refused' });
    askCheck('reset');
  }
  function renderTurnstile(): void {
    clearTimeout(turnstileRenderTimer);
    if (check.value !== 'waiting' && !step({ type: 'render' })) return;
    // A late load can still render. Leave the email and copy controls
    // available in case the visitor has already started using them.
    if (errEl.textContent === SECURITY_CHECK_COPY) clearError();
    slot!.dataset.mounted = '';
    askCheck('render');
  }
  function scheduleTurnstileRender(): void {
    // Mounting the widget can block typing on a slower phone. Start in a
    // pause, or immediately if the visitor submits the form first.
    clearTimeout(turnstileRenderTimer);
    turnstileRenderTimer = setTimeout(renderTurnstile, Math.max(0, 600 - (Date.now() - lastInputAt)));
  }
  addEventListener('message', (event: MessageEvent<CheckMessage | null>) => {
    if (!checkFrame?.contentWindow || event.source !== checkFrame.contentWindow || event.origin !== CHECK_ORIGIN) return;
    const said = event.data?.securityCheck;
    if (said === 'loaded') {
      if (!step({ type: 'loaded' })) return;
      clearTimeout(turnstileLoadTimer);
      if (check.value === 'waiting') renderTurnstile();
      else scheduleTurnstileRender();
    } else if (said === 'token') {
      const token = event.data?.token;
      if (typeof token === 'string' && token) step({ type: 'token', token });
    } else if (said === 'expired') {
      step({ type: 'expired' });
    } else if (said === 'error') {
      securityCheckUnavailable();
    }
  });
  function loadTurnstile(): void {
    if (!slot || document.prerendering || !step({ type: 'start' })) return;
    checkFrame = document.createElement('iframe');
    checkFrame.title = 'Security check';
    checkFrame.setAttribute('sandbox', CHECK_SANDBOX);
    checkFrame.src = SECURITY_CHECK_URL;
    // A stalled or refused frame says nothing. Offer the draft without
    // making the visitor wait for the browser's network timeout.
    turnstileLoadTimer = setTimeout(securityCheckUnavailable, 10_000);
    delete slot.dataset.mounted;
    slot.replaceChildren(checkFrame);
  }
  form.addEventListener('focusin', loadTurnstile);
  form.addEventListener('pointerdown', loadTurnstile);
  form.addEventListener('input', () => {
    // An edit supersedes the draft that Send validated. Keep the check running
    // so the visitor can send the corrected draft when ready.
    step({ type: 'edit' });
    lastInputAt = Date.now();
    loadTurnstile();
    if (check.value === 'loaded') scheduleTurnstileRender();
  });

  // Warm the connection to the intake API with an empty OPTIONS while the visitor types (t20932).
  let warmedAt = 0;
  function warmSend(): void {
    const now = Date.now();
    if (now - warmedAt < 60_000) return;
    warmedAt = now;
    fetch(ENDPOINT_URL, { method: 'OPTIONS', credentials: 'omit' }).catch(() => {});
  }
  form.addEventListener('focusin', warmSend);
  form.addEventListener('input', warmSend);

  let turnstileFailures = 0;
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    sendEnquiry().catch(() => {
      showDeliveryError('Couldn’t reach us just now.');
      for (const field of fieldControls) field.readOnly = false;
      servicePick.disabled = false;
      submitBtn.disabled = false;
      submitLabel.textContent = SEND_LABEL;
    });
  });

  type EnquiryDraft = {
    nameEl: HTMLInputElement;
    emailEl: HTMLInputElement;
    companyEl: HTMLInputElement;
    timeSinkEl: HTMLTextAreaElement;
    name: string;
    email: string;
    company: string;
    timeSink: string;
    message: string;
  };

  function collectEnquiryDraft(): EnquiryDraft {
    const [nameEl, emailEl, companyEl, timeSinkEl, teamEl, extraEl] = fieldControls as [
      HTMLInputElement, HTMLInputElement, HTMLInputElement, HTMLTextAreaElement, HTMLInputElement, HTMLTextAreaElement,
    ];
    const name = nameEl.value.trim();
    const email = emailEl.value.trim();
    const company = companyEl.value.trim();
    const timeSink = timeSinkEl.value.trim();
    const team = teamEl.value.trim();
    const extra = extraEl.value.trim();
    const chosen = chosenService();

    // Compose the single message field the intake contract expects.
    let message = (chosen ? `Interested in: ${chosen.label}\n\n` : '') + timeSink;
    if (team) message += `\n\nTeam size: ${team}`;
    if (extra) message += `\n\nAlso: ${extra}`;

    return { nameEl, emailEl, companyEl, timeSinkEl, name, email, company, timeSink, message };
  }

  function validateEnquiryDraft(draft: EnquiryDraft): boolean {
    const { nameEl, emailEl, companyEl, timeSinkEl, name, email, company, timeSink, message } = draft;
    // Client-side validation mirroring the endpoint's limits.
    const limits = FIELD_LIMITS;
    if (!name) {
      failField(nameEl, NAME_MISSING);
      return false;
    }
    if (name.length > limits.name) {
      failField(nameEl, `Name is a bit long — keep it under ${limits.name} characters.`);
      return false;
    }
    // The browser's own check passes `jane@gmail`; the endpoint refuses it, so check its shape too.
    if (!email || emailEl.validity.typeMismatch || !REPLY_ADDRESS_SHAPE.test(email)) {
      failField(emailEl, EMAIL_INVALID);
      return false;
    }
    if (email.length > limits.email) {
      failField(emailEl, 'That email looks too long to be right.');
      return false;
    }
    if (!timeSink) {
      failField(timeSinkEl, TIME_SINK_MISSING);
      return false;
    }
    if (company.length > limits.company) {
      failField(companyEl, COMPANY_TOO_LONG);
      return false;
    }
    if (message.length > limits.message) {
      failField(null, `Your message is over the ${limits.message}-character limit across the message, team size and extra boxes. Please shorten any of them.`);
      return false;
    }
    return true;
  }

  async function prepareSendToken(): Promise<string | null> {
    // A failed frame can recover on its own until the visitor sends again.
    // If it still has no token, start a fresh check without reloading the draft.
    step({ type: 'retry' });
    loadTurnstile();
    if (!slot) {
      securityCheckUnavailable();
      return null;
    }
    if (check.value === 'loaded') renderTurnstile();
    submitBtn.disabled = true;
    submitLabel.textContent = 'Sending…';
    const token = await submitToken();
    if (!token) {
      submitBtn.disabled = false;
      submitLabel.textContent = SEND_LABEL;
      if (token !== null && check.value !== 'failed') showError('Please complete the security check above.');
      return null;
    }
    return token;
  }

  async function sendPayload(payload: {
    name: string;
    email: string;
    company: string | undefined;
    message: string;
    turnstileToken: string;
    website: string;
  }, draft: EnquiryDraft): Promise<void> {
    // The request now has a fixed draft. Keep it readable while sending and
    // restore editing on failure, so a successful send can't discard a correction.
    for (const field of fieldControls) field.readOnly = true;
    servicePick.disabled = true;
    let sent = false;

    try {
      const res = await fetch(ENDPOINT_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'omit',
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15_000),
      });

      sent = await handleEnquiryResponse(res, draft);
      if (sent) showEnquiryConfirmation();
    } catch {
      // Network / CORS failure (expected off the production origin).
      showDeliveryError('Couldn’t reach us just now.');
    } finally {
      // A Turnstile token is single-use, and any request that reached the
      // API may have spent it: a resend with the old one gets a 403.
      if (sent) step({ type: 'sent' });
      else resetTurnstile();
      for (const field of fieldControls) field.readOnly = false;
      servicePick.disabled = false;
      submitBtn.disabled = false;
      submitLabel.textContent = SEND_LABEL;
    }
  }

  async function handleEnquiryResponse(res: Response, draft: EnquiryDraft): Promise<boolean> {
    if (res.status === 200) {
      const answer = await answerOf(res);
      if (!answer.ok) showDeliveryError(copyFor(null));
      return Boolean(answer.ok);
    }
    if (res.status === 400) await handleRefusedEnquiry(res, draft);
    else if (res.status === 403) await handleTurnstileResponse(res);
    else if (res.status === 429) await handleRateLimitResponse(res);
    else showDeliveryError(copyFor(null));
    return false;
  }

  function showEnquiryConfirmation(): void {
    form.style.display = 'none';
    confirmEl.hidden = false;
    confirmEl.scrollIntoView({ block: 'center' });
    // The focused Send button was just hidden with the form; land
    // keyboard and screen-reader users on the confirmation instead.
    confirmEl.querySelector('h2')?.focus({ preventScroll: true });
  }

  async function handleRefusedEnquiry(res: Response, draft: EnquiryDraft): Promise<void> {
    // The endpoint refused a field this page let through: mark that box, as our own check does.
    // A refusal that names no field leaves the visitor nothing to correct, so offer email too.
    const answer = await answerOf(res);
    const refused = refusedField(answer);
    if (refused === 'name') failField(draft.nameEl, NAME_MISSING);
    else if (refused === 'email') failField(draft.emailEl, EMAIL_INVALID);
    else if (refused === 'company') failField(draft.companyEl, COMPANY_TOO_LONG);
    else if (refused === 'message') failField(draft.timeSinkEl, TIME_SINK_MISSING);
    else showDeliveryError(copyFor(answer, 'Something in the form needs a second look.'));
  }

  async function handleTurnstileResponse(res: Response): Promise<void> {
    const answer = await answerOf(res);
    // A bad token and a bad server secret can both be 403. Offer email after a repeat.
    turnstileFailures += 1;
    if (answer.error === 'turnstile_unavailable' || answer.error === 'server_misconfigured') {
      showDeliveryError(copyFor(answer));
    } else if (turnstileFailures >= 2) {
      showDeliveryError('The security check keeps failing.');
    } else {
      showError(copyFor(answer, 'The security check needs another go — please complete it again and resend.'));
    }
  }

  async function handleRateLimitResponse(res: Response): Promise<void> {
    const answer = await answerOf(res);
    const secs = typeof answer.retryAfterMs === 'number' && answer.retryAfterMs > 0 ? Math.ceil(answer.retryAfterMs / 1000) : null;
    showError(copyFor(answer, `Whoa, easy — that’s a lot of sending. ${secs ? `Give it about ${secs} seconds` : 'Give it a moment'} and try once more.`));
  }

  async function sendEnquiry(): Promise<void> {
    if (submitBtn.disabled) return;
    clearError();
    const draft = collectEnquiryDraft();
    if (!validateEnquiryDraft(draft)) return;
    const token = await prepareSendToken();
    if (!token) return;

    await sendPayload({
      name: draft.name,
      email: draft.email,
      company: draft.company || undefined,
      message: draft.message,
      turnstileToken: token,
      website: trapValue(control('leave_blank')),
    }, draft);
  }

  submitBtn.disabled = false;
  form.hidden = false;
  byId('form-unavailable').hidden = true;
}

const form = document.getElementById('contact-form');
if (form instanceof HTMLFormElement) start(form);
