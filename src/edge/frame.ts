import { frameMachine } from './frame-machine.ts';

declare const turnstile: {
  render(selector: string, options: Record<string, unknown>): string;
  reset(widget: string): void;
};
declare global {
  interface Window { onTurnstileLoad: () => void }
}

const root = document.documentElement;
const parentOrigin = root.dataset.parent!;
let state = frameMachine.initialState;
let widget: string | undefined;
function step(type: 'loaded' | 'render' | 'reset' | 'token' | 'expired' | 'error', token?: string) {
  const [next] = frameMachine.transition(state, { type });
  if (next === state) return;
  state = next;
  if (type !== 'render' && type !== 'reset') {
    parent.postMessage(token ? { securityCheck: type, token } : { securityCheck: type }, parentOrigin);
  }
  if (state.value !== 'drawing') return;
  try {
    if (widget !== undefined) return turnstile.reset(widget);
    widget = turnstile.render('#check', {
      sitekey: root.dataset.sitekey, theme: 'dark',
      callback: (value: string) => step('token', value),
      'expired-callback': () => step('expired'),
      'timeout-callback': () => step('expired'),
      'error-callback': () => { step('error'); return true; },
    });
  } catch {
    step('error');
  }
}

window.onTurnstileLoad = () => step('loaded');
addEventListener('message', (event: MessageEvent) => {
  if (event.source !== parent || event.origin !== parentOrigin) return;
  const command: unknown = event.data?.securityCheck;
  if (command === 'render' || (command === 'reset' && widget !== undefined)) step(command);
});
addEventListener('error', event => {
  if (event.target instanceof HTMLScriptElement) step('error');
}, true);
