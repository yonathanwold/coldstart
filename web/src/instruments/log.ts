/** What happened, as a list that can be clicked to go back to any of it. */

import { h } from '../dom';
import { elapsed } from '../format';
import { log } from '../receiver/log';
import type { Actions, Instrument, Moment } from './instrument';

export class LogList implements Instrument {
  private readonly list = h('ol');
  readonly element = h('div', { class: 'fill log' }, this.list);
  private key = '';
  private current = -2;

  constructor(private readonly actions: Actions) {}

  draw({ time, history }: Moment) {
    const entries = log(history);
    const key = `${entries.length} ${entries.at(-1)?.text}`;
    if (key !== this.key) {
      this.key = key;
      this.current = -2;
      this.list.replaceChildren(
        ...entries.map((entry) =>
          h('li', {}, h(
            'button',
            { type: 'button', class: entry.bad ?? '', onclick: () => this.actions.seek(entry.time + 0.05) },
            h('time', {}, elapsed(entry.time)),
            h('span', {}, entry.text),
          )),
        ),
      );
    }
    const current = entries.findLastIndex((e) => e.time <= time + 0.01);
    if (current === this.current) return;
    this.current = current;
    [...this.list.children].forEach((item, i) => {
      item.classList.toggle('ahead', i > current);
      item.toggleAttribute('aria-current', i === current);
    });
    const item = this.list.children[current] as HTMLElement | undefined;
    if (item) this.element.scrollTop = item.offsetTop - this.element.clientHeight / 2;
  }
}
