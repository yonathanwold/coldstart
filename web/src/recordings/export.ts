/** Taking results away: tracks for a map, numbers for a spreadsheet, a report to print. */

import { h } from '../dom';
import { type History, last, speed } from '../receiver/history';
import { log } from '../receiver/log';
import { openReport } from '../views/report';
import { type Item, encode } from './library';

export function exportMenu(item: Item, history: History) {
  const menu = h('details', { class: 'menu' });
  const choice = (text: string, note: string, act: () => void) =>
    h('button', { type: 'button', onclick: () => {
      menu.open = false;
      act();
    } }, h('b', {}, text), h('span', {}, note));
  const name = item.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'recording';
  // A link to a file on this computer is no use to anyone else.
  const share = 'scenario' in item.job && location.protocol !== 'file:' ? item.job.scenario : null;
  menu.append(
    h('summary', { class: 'button quiet' }, 'Export'),
    h(
      'div',
      {},
      choice('Report', 'Everything on a page or two, to print or keep as a PDF', () => openReport(item, history)),
      choice('Track', 'GPX, for Google Earth and other maps', () => save(`${name}.gpx`, 'application/gpx+xml', gpx(item, history))),
      choice('Positions', 'CSV, ten a second with speed and verdict', () => save(`${name}-positions.csv`, 'text/csv', positions(history))),
      choice('Log', 'CSV, what happened and when', () => save(`${name}-log.csv`, 'text/csv', events(history))),
      share && choice('Copy a link', 'Anyone with Coldstart can open the same recording', () => {
        const link = `${location.href.split('#')[0]}#/shared/${encode(item.title, share)}`;
        void navigator.clipboard.writeText(link);
      }),
    ),
  );
  // Closes like a menu should: on a click anywhere else, or Escape.
  menu.addEventListener('focusout', (e) => {
    if (!menu.contains(e.relatedTarget as Node | null)) menu.open = false;
  });
  menu.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') menu.open = false;
  });
  return menu;
}

function save(name: string, type: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  h('a', { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

const escape = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const iso = (history: History, time: number) => {
  const unix = history.unix(time);
  return unix === null ? null : new Date(unix).toISOString();
};

/** One track for each position there was, since a fake one is worth seeing too. */
export function gpx(item: Item, history: History) {
  const fake = history.report(history.time)?.fake ?? null;
  const tracks = history.fixes.flatMap((fixes, story) => {
    if (fixes.length === 0) return [];
    const name = fake === null ? (story === 0 ? 'Position' : 'Second position') : story === fake ? 'Fake position' : 'Real position';
    // A gap in the positions starts a new segment.
    const segments: string[][] = [[]];
    fixes.forEach(({ time, value: f }, i) => {
      if (i > 0 && time - fixes[i - 1]!.time > 1.5) segments.push([]);
      const at = iso(history, time);
      segments.at(-1)!.push(
        `      <trkpt lat="${f.latitude.toFixed(7)}" lon="${f.longitude.toFixed(7)}"><ele>${f.height.toFixed(1)}</ele>${at ? `<time>${at}</time>` : ''}<sat>${f.satellites.length}</sat><hdop>${f.horizontalDilution.toFixed(2)}</hdop></trkpt>`,
      );
    });
    return [`  <trk>\n    <name>${name}</name>\n${segments.map((s) => `    <trkseg>\n${s.join('\n')}\n    </trkseg>`).join('\n')}\n  </trk>`];
  });
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Coldstart" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata><name>${escape(item.title)}</name><desc>${item.kind === 'made' || item.kind === 'recreated' ? 'Simulated signals. Heights' : 'Heights'} are above the WGS 84 ellipsoid.</desc></metadata>
${tracks.join('\n')}
</gpx>
`;
}

/** Quotes a value if it needs it. */
const cell = (value: string | number | null) => {
  const text = value === null ? '' : String(value);
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};
const table = (rows: (string | number | null)[][]) => `${rows.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;

export function positions(history: History) {
  const rows = history.fixes
    .flatMap((fixes, story) => fixes.map((fix) => ({ ...fix, story })))
    .sort((a, b) => a.time - b.time || a.story - b.story)
    .map(({ time, value: f, story }) => {
      const report = last(history.reports, time)?.value;
      const course = f.motion ? ((Math.atan2(f.motion[0], f.motion[1]) * 180) / Math.PI + 360) % 360 : null;
      return [
        time.toFixed(1), iso(history, time), story + 1, f.latitude.toFixed(7), f.longitude.toFixed(7), f.height.toFixed(2),
        speed(f).toFixed(2), course === null ? null : course.toFixed(1), f.satellites.length, f.disagreement.toFixed(2),
        f.horizontalDilution.toFixed(2), report?.verdict ?? 'unknown',
        report?.fake === null || report?.fake === undefined ? null : report.fake === story ? 'yes' : 'no',
      ];
    });
  return table([
    ['seconds', 'utc', 'position', 'latitude', 'longitude', 'height_m', 'speed_m_s', 'course_deg', 'satellites', 'disagreement_m', 'hdop', 'verdict', 'fake'],
    ...rows,
  ]);
}

export function events(history: History) {
  return table([['seconds', 'utc', 'event'], ...log(history).map((e) => [e.time.toFixed(1), iso(history, e.time), e.text])]);
}
