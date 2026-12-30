/** Opening a recording from a file, by choosing it or by dropping it anywhere. */

import { h } from '../dom';
import { guess } from '../recordings/files';
import { addFile } from '../recordings/library';
import { BITS_PER_SAMPLE, type Format } from '../receiver/messages';

const FORMATS: [Format, string][] = [
  ['int8', '8-bit signed'],
  ['uint8', '8-bit unsigned (RTL-SDR)'],
  ['real8', '8-bit without Q'],
  ['int16', '16-bit'],
  ['float32', '32-bit float'],
  ['packed2', '2-bit packed'],
];

let dialog: HTMLDialogElement | null = null;
let choose: (file: File) => void = () => {};

export function openFile() {
  dialog ??= build();
  if (!dialog.open) dialog.showModal();
}

/** Lets people drop a file on any page. */
export function offerFiles() {
  window.addEventListener('dragover', (event) => event.preventDefault());
  window.addEventListener('drop', (event) => {
    event.preventDefault();
    const file = event.dataTransfer?.files[0];
    if (!file) return;
    openFile();
    choose(file);
  });
}

function build() {
  let file: File | null = null;
  const chosen = h('span', { class: 'chosen' }, 'or drop one anywhere');
  const picker = h('input', { type: 'file', onchange: () => picker.files?.[0] && choose(picker.files[0]) });
  const format = h('select', {}, ...FORMATS.map(([value, text]) => h('option', { value }, text)));
  const rate = h('input', { type: 'number', min: '2', max: '60', step: 'any', value: '4', required: true });
  const offset = h('input', { type: 'number', min: '-30', max: '30', step: 'any', value: '0', required: true });
  const run = h('button', { type: 'submit', disabled: true }, 'Listen to it');

  choose = (next) => {
    file = next;
    const guessed = guess(next.name);
    chosen.textContent = `${next.name}, ${(next.size / 1e6).toFixed(0)} MB`;
    format.value = guessed.format;
    rate.value = String(guessed.rate / 1e6);
    run.disabled = false;
  };

  const form = h(
    'form',
    { method: 'dialog' },
    h('h2', {}, 'Open a recording'),
    h('p', {}, 'Raw I/Q samples centered near 1575.42 MHz, at least 36 seconds long. A HackRF or an RTL-SDR with an active GPS antenna will do. The file stays on your computer.'),
    h('label', { class: 'file' }, picker, h('span', { class: 'link' }, 'Choose a file'), chosen),
    h(
      'div',
      { class: 'settings' },
      h('label', { class: 'wide' }, 'Sample format', format),
      h('label', {}, 'Million samples a second', rate),
      h('label', {}, 'Carrier offset in MHz', offset),
    ),
    h('div', { class: 'buttons' }, h('button', { type: 'button', class: 'quiet', onclick: () => dialog!.close() }, 'Cancel'), run),
  );
  form.onsubmit = () => {
    if (!file) return;
    const samples = { source: file, format: format.value as Format, rate: Number(rate.value) * 1e6, intermediate: Number(offset.value) * 1e6 };
    const seconds = file.size / ((samples.rate * BITS_PER_SAMPLE[samples.format]) / 8);
    location.hash = `#/listen/${addFile(file.name, seconds, samples).id}`;
  };
  const element = h('dialog', { attrs: { 'aria-label': 'Open a recording' } }, form);
  document.body.append(element);
  return element;
}
