/** Where a recording comes from, and what in it is real. */

import { h } from '../dom';
import type { Item } from '../recordings/library';

export function aboutDialog({ id, title, about }: Item) {
  const close = () => dialog.close();
  const dialog: HTMLDialogElement = h(
    'dialog',
    { class: 'about', data: { item: id }, onclose: () => dialog.remove(), onclick: (e) => e.target === dialog && close() },
    h('h2', {}, title),
    ...about.paragraphs.map((text) => h('p', {}, text)),
    about.sources.length > 0 &&
      h(
        'p',
        { class: 'sources' },
        about.sources.length === 1 ? 'Source: ' : 'Sources: ',
        ...about.sources.flatMap(({ text, url }, i) => [i > 0 && '; ', h('a', { href: url, target: '_blank', rel: 'noreferrer' }, text)]),
      ),
    h('div', { class: 'buttons' }, h('button', { type: 'button', onclick: close }, 'Close')),
  );
  document.body.append(dialog);
  dialog.showModal();
}
