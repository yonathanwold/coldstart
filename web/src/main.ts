import '@fontsource-variable/geist';
import './style.css';
import { calm } from './canvas';
import { Ground } from './map/ground';
import { decode, find, saveMade } from './recordings/library';
import { earth } from './views/earth';
import { HowView } from './views/how';
import { LibraryView } from './views/library';
import { ListenView } from './views/listen';
import { MakeView } from './views/make';
import { offerFiles } from './views/open';
import type { View } from './views/view';
import init from './wasm/coldstart_web.js';

const page = document.getElementById('page')!;
const actions = document.getElementById('actions')!;

let view: View | null = null;
/** Milliseconds that the first screen stays up, so that it is seen and not just a flash. */
const GREETING = 1500;
/** One map for every page, so the coastlines only load once. */
const ground = new Ground(() => view?.changed?.());

/** The page for an address, such as #/listen/roof. */
function route(address: string): View {
  const [, name = '', rest = ''] = /^#\/([a-z]*)\/?(.*)$/.exec(address) ?? [];
  switch (name) {
    case 'listen': {
      const item = find(rest);
      if (item) return new ListenView(item, ground);
      break;
    }
    case 'shared': {
      const shared = decode(rest);
      if (shared) {
        const item = saveMade(shared.title, 'Somebody shared this with you', shared.scenario);
        history.replaceState(null, '', `#/listen/${item.id}`);
        return new ListenView(item, ground);
      }
      break;
    }
    case 'make':
      return new MakeView(ground, find(rest));
    case 'how':
      return new HowView();
  }
  if (address && address !== '#/') history.replaceState(null, '', '#/');
  return new LibraryView(ground);
}

function show() {
  view?.leave?.();
  view = route(location.hash);
  document.title = view.title;
  page.replaceChildren(view.element);
  actions.replaceChildren(...(view.actions ?? []));
  const section = location.hash.split('/')[1] ?? '';
  for (const link of document.querySelectorAll<HTMLAnchorElement>('#bar nav a')) {
    const own = link.hash.split('/')[1] ?? '';
    link.toggleAttribute('aria-current', own === section);
  }
  window.scrollTo(0, 0);
}

let previous = performance.now();
function frame(now: number) {
  view?.frame?.(Math.min(0.1, (now - previous) / 1000));
  previous = now;
  requestAnimationFrame(frame);
}

window.addEventListener('hashchange', show);
window.addEventListener('keydown', (event) => view?.key?.(event));
const resized = () => (view?.resized ? view.resized() : view?.changed?.());
new ResizeObserver(resized).observe(document.body);
void document.fonts.ready.then(resized);
offerFiles();
ground.load();
// The pages use a few of the receiver's sums, so it has to be there first.
void init().then(() => {
  show();
  requestAnimationFrame(frame);
  // A recording goes on using the first screen for its search.
  if (view instanceof ListenView) return;
  const left = calm() ? 0 : GREETING - performance.now();
  setTimeout(() => view instanceof ListenView || earth.close(), Math.max(0, left));
});
