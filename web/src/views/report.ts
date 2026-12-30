/** Everything about one recording on a page or two, made for printing. */

import { Ground } from '../map/ground';
import { Plot } from '../map/plot';
import { framing } from '../map/camera';
import { onPaper } from '../canvas';
import { h } from '../dom';
import { clock, coordinates, date, elapsed, length } from '../format';
import { TRUST } from '../instruments/readings';
import type { History } from '../receiver/history';
import { log } from '../receiver/log';
import { conclude, type Item } from '../recordings/library';
import { finding } from './library';

const SIZE = { width: 660, height: 330, x: 0, y: 0 };

export function openReport(item: Item, history: History) {
  const dialog = h('dialog', { class: 'report', data: { item: item.id }, onclose: () => {
    document.body.classList.remove('printing');
    dialog.remove();
  } });
  document.body.classList.add('printing');
  dialog.append(
    h('div', { class: 'buttons' }, h('button', { type: 'button', class: 'quiet', onclick: () => dialog.close() }, 'Close'), h('button', { type: 'button', onclick: () => print() }, 'Print or save as PDF')),
    build(item, history),
  );
  document.body.append(dialog);
  dialog.showModal();
}

function build(item: Item, history: History) {
  const result = conclude(history);
  const unix = history.unix(0);
  const simulated = item.kind === 'made' || item.kind === 'recreated';
  const facts: [string, string][] = [
    ['Recorded', unix === null ? 'Date never received' : `${date(unix)}, ${clock((unix / 1000) % 86_400)} UTC`],
    ['Length', `${Math.round(history.time)} seconds${history.done ? '' : ' received so far'}, ${(history.rate / 1e6).toFixed(2)} million samples a second`],
    ['Signals', simulated ? 'Simulated by Coldstart' : 'A real recording'],
  ];
  const end = history.time;
  const fake = history.report(end)?.fake ?? null;
  const best = fake === 0 ? 1 : 0;
  const place = history.position(best, end) ?? history.position(1 - best, end);
  if (place) facts.push([fake === null ? 'Position' : 'Real position', `${coordinates(place.latitude, place.longitude)}, ${length(Math.abs(place.height))} ${place.height < 0 ? 'below' : 'above'} the ellipsoid`]);
  const other = fake === null ? null : history.position(fake, end);
  if (other) facts.push(['Fake position', `${coordinates(other.latitude, other.longitude)}`]);

  return h(
    'article',
    {},
    h('h1', {}, item.title),
    h('p', { class: `finding ${result?.verdict ?? 'unknown'}` }, result ? finding(result) : 'No position'),
    h('dl', { class: 'facts' }, ...facts.map(([name, value]) => h('div', {}, h('dt', {}, name), h('dd', {}, value)))),
    place && map(item, history),
    h('h2', {}, 'Checks'),
    checks(history),
    h('h2', {}, 'Satellites'),
    satellites(history),
    h('h2', {}, 'What happened'),
    h('ol', { class: 'events' }, ...log(history).map((e) => h('li', {}, h('time', {}, elapsed(e.time)), h('span', {}, e.text)))),
    h('p', { class: 'small' }, 'Made by Coldstart, a GPS L1 C/A receiver. Positions are WGS 84. Coastlines from Natural Earth. Streets © OpenStreetMap contributors.'),
  );
}

/** The map as it is at the end, drawn afresh at the size of the page. */
function map(item: Item, history: History) {
  const canvas = h('canvas', { attrs: { role: 'img', 'aria-label': 'Map of the position', 'data-print': '' } });
  const box = h('figure', {}, canvas);
  const ground = new Ground(() => draw());
  const plot = new Plot(canvas, ground);
  plot.known = item.known;
  const draw = () => {
    if (!canvas.isConnected) return;
    const camera = framing(history.time, history, { ...SIZE, span: item.span });
    if (!camera) return;
    // The second pass knows where the first one put its labels.
    onPaper(() => {
      plot.draw(history.time, history, camera, true);
      plot.draw(history.time, history, camera, true);
    });
  };
  ground.load();
  requestAnimationFrame(draw);
  return box;
}

function checks(history: History) {
  const rows = TRUST.map((strip) => {
    const points = strip.points(history);
    const worst = points.reduce((a, p) => (p.value > a.value ? p : a), { time: 0, value: 0 });
    const bad = points.filter((p) => p.bad).length * 0.1;
    return h(
      'tr',
      {},
      h('th', { attrs: { scope: 'row' } }, strip.name),
      h('td', {}, strip.note),
      h('td', {}, worst.value > 0 ? `${strip.say(worst.value)} at ${elapsed(worst.time)}` : strip.say(0)),
      h('td', { class: bad > 0 ? 'bad' : '' }, bad > 0 ? `Over the limit for ${bad < 1 ? 'under a second' : `${Math.round(bad)} s`}` : 'Fine'),
    );
  });
  return h('table', {}, h('thead', {}, h('tr', {}, ...['Check', 'What it looks for', 'Worst reading', 'Result'].map((t) => h('th', {}, t)))), h('tbody', {}, ...rows));
}

function satellites(history: History) {
  const rows = [...new Set(history.tracks.map((t) => t.prn))].sort((a, b) => a - b).map((prn) => {
    const own = history.tracks.filter((t) => t.prn === prn);
    const states = own.filter((t) => t.copy === 0).flatMap((t) => t.states).filter((s) => s.strength > 25);
    const strength = states.reduce((sum, s) => sum + s.strength, 0) / (states.length || 1);
    const seen = history.fixes.flat().findLast((f) => f.value.satellites.some((s) => s.prn === prn))?.value.satellites.find((s) => s.prn === prn);
    const words = own.flatMap((t) => t.words);
    const good = words.filter((w) => w.data !== null).length;
    const degrees = (radians: number) => `${Math.round(((radians * 180) / Math.PI + 360) % 360)}°`;
    return h(
      'tr',
      {},
      h('th', { attrs: { scope: 'row' } }, String(prn)),
      h('td', {}, `${strength.toFixed(0)} dB-Hz`),
      h('td', {}, seen ? degrees(seen.elevation) : 'Not used'),
      h('td', {}, seen ? degrees(seen.azimuth) : ''),
      h('td', {}, words.length > 0 ? `${good} of ${words.length}` : 'None'),
      h('td', { class: own.some((t) => t.copy === 1) ? 'bad' : '' }, own.some((t) => t.copy === 1) ? 'Yes' : 'No'),
    );
  });
  return h('table', {}, h('thead', {}, h('tr', {}, ...['Satellite', 'Typical strength', 'Above the horizon', 'Direction', 'Words read', 'Heard twice'].map((t) => h('th', {}, t)))), h('tbody', {}, ...rows));
}

