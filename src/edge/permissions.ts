// What a browser may let automancer.uk use: the Permissions-Policy header (t36162).
//
// A feature a page's policy leaves unnamed is the browser's to grant, and Chromium grants 74 of
// the 78 it knows to every page by default: USB, serial and HID devices, payments, passkeys and
// identity credentials, screen capture, reading the clipboard, the visitor's local network, idle
// detection, on-device AI models, and the client hints that report the device model, CPU and
// exact browser version. The site uses none of them, so a script that ever ran here (a
// compromised dependency, or an injection the CSP missed) could still have reached each one, and
// any frame the page held would have been handed most of them. Now every feature is named:
//
// - PAGE_FEATURES: what the site's own pages use. Copy buttons write to the clipboard.
// - CHECK_FEATURES: what Cloudflare Turnstile, in the security check frame, held before this
//   policy (measured in Chromium on 13 Dec 2026), and still holds. A page can pass a feature to a
//   frame only while it holds the feature itself, so pages keep these too, and pass them to the
//   check frame's origin alone; the frame passes them to Cloudflare's alone. Turnstile asks for
//   more in its own frame's `allow` (fullscreen, autoplay, keyboard-map, cross-origin-isolated,
//   xr-spatial-tracking), but those are 'self' by default, so it has never held them here.
// - DENIED_FEATURES: every other feature the journey's Chromium knows, refused to every page and
//   frame. The journey fails when that Chromium knows a feature this file does not name, or no
//   longer knows one it does (an unknown name only costs a console warning, but it is dead text),
//   so a browser update cannot quietly grant something new: name it here first.
export const SECURITY_CHECK_ORIGIN = 'https://check.automancer.uk';
export const TURNSTILE_ORIGIN = 'https://challenges.cloudflare.com';

export const PAGE_FEATURES = ['clipboard-write'] as const;

export const CHECK_FEATURES = [
  'aria-notify', 'ch-save-data', 'ch-ua', 'ch-ua-high-entropy-values', 'ch-ua-mobile', 'ch-ua-platform',
  'deferred-fetch-minimal', 'gamepad', 'media-playback-while-not-visible', 'picture-in-picture',
  'private-state-token-issuance', 'private-state-token-redemption', 'storage-access',
] as const;

export const DENIED_FEATURES = [
  'accelerometer', 'autoplay', 'camera', 'captured-surface-control', 'ch-device-memory', 'ch-downlink',
  'ch-dpr', 'ch-ect', 'ch-prefers-color-scheme', 'ch-prefers-reduced-motion',
  'ch-prefers-reduced-transparency', 'ch-rtt', 'ch-ua-arch', 'ch-ua-bitness', 'ch-ua-form-factors',
  'ch-ua-full-version', 'ch-ua-full-version-list', 'ch-ua-model', 'ch-ua-platform-version', 'ch-ua-wow64',
  'ch-viewport-height', 'ch-viewport-width', 'ch-width', 'clipboard-read', 'compute-pressure',
  'cross-origin-isolated', 'deferred-fetch', 'digital-credentials-create', 'digital-credentials-get',
  'display-capture', 'encrypted-media', 'focus-without-user-activation', 'fullscreen', 'geolocation',
  'gyroscope', 'hid', 'identity-credentials-get', 'idle-detection', 'keyboard-map', 'language-detector',
  'language-model', 'local-fonts', 'local-network', 'local-network-access', 'loopback-network',
  'magnetometer', 'microphone', 'midi', 'on-device-speech-recognition', 'otp-credentials', 'payment',
  'publickey-credentials-create', 'publickey-credentials-get', 'screen-wake-lock', 'serial',
  'speaker-selection', 'summarizer', 'sync-xhr', 'translator', 'unload', 'usb', 'web-app-installation',
  'window-management', 'xr-spatial-tracking',
] as const;

const deny = (features: readonly string[]) => features.map((feature) => `${feature}=()`);
const keep = (origin: string) => CHECK_FEATURES.map((feature) => `${feature}=(self "${origin}")`);

/** Every response from automancer.uk: its own features, the check frame's, and nothing else. */
export const PAGE_PERMISSIONS = [
  ...deny(DENIED_FEATURES), ...PAGE_FEATURES.map((feature) => `${feature}=(self)`), ...keep(SECURITY_CHECK_ORIGIN),
].join(', ');

/** The security check frame: Turnstile's features, for Cloudflare's frame alone. */
export const CHECK_PERMISSIONS = [...deny([...DENIED_FEATURES, ...PAGE_FEATURES]), ...keep(TURNSTILE_ORIGIN)].join(', ');
