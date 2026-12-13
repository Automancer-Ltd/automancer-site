import { frameMachine } from './frame-machine.ts';

type Command = typeof import('./frame-protocol.ts').commands.Type;
type Message = typeof import('./frame-protocol.ts').messages.Type;
declare const FRAME_COMMANDS: readonly Command[];
declare const FRAME_MESSAGES: readonly Message[];
const commandFrom = (value: unknown) => FRAME_COMMANDS.find(name => name === value);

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
function step(type: Command | Message, token?: string) {
  if (type === 'token' && (typeof token !== 'string' || !token)) return;
  const [next] = frameMachine.transition(state, { type });
  if (next === state) return;
  state = next;
  if (FRAME_MESSAGES.some(name => name === type)) {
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
  const command = commandFrom(event.data?.securityCheck);
  if (command && (command !== 'reset' || widget !== undefined)) step(command);
});
addEventListener('error', event => {
  if (event.target instanceof HTMLScriptElement) step('error');
}, true);
