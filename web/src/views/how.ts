/** How the receiver works, how it spots fakes, and how well. */

import { h } from '../dom';
import { author } from './author';
import { BuriedFigure, ClockFigure, TakeoverFigure } from './figures';
import type { View } from './view';

const link = (text: string, href: string) => h('a', { href, target: '_blank', rel: 'noreferrer' }, text);
const p = (...inside: (Node | string)[]) => h('p', {}, ...inside);

export class HowView implements View {
  readonly title = 'How it works - Coldstart';
  readonly element: HTMLElement;
  private readonly buried = new BuriedFigure();
  private readonly clock = new ClockFigure();
  private readonly takeover = new TakeoverFigure();
  private readonly figures = [this.buried, this.clock, this.takeover];

  constructor() {
    const section = (title: string, ...inside: Node[]) => h('section', {}, h('h2', {}, title), h('div', {}, ...inside));
    this.element = h(
      'main',
      { class: 'how' },
      h('h1', {}, 'How it works'),
      section(
        'Finding something quieter than the noise',
        p('Even a strong satellite is about 25 times weaker than the noise around it. What gives it away is its code: 1,023 ones and zeros in a fixed order, repeated every millisecond. Add up a whole repeat in step with the right code and the signal builds while the noise cancels.'),
        p('The receiver doesn’t know which satellites are up, where in its code each one is, or exactly what frequency it’s on. So it tries all 32 codes, at 2,048 starting points and 81 frequencies. That is 5.3 million combinations, and a Fourier transform tests all the starting points at once.'),
        this.buried.element,
      ),
      section(
        'Holding on and reading',
        p('The satellites move at nearly 4 km/s and the radio’s own clock drifts, so a signal never stays where it was found. One loop keeps a local wave in step with the carrier and another keeps the code lined up, both corrected a thousand times a second.'),
        p('Once a signal is held steady it flips up and down fifty times a second. Those are the bits of its message. Every 30 bits end with six check bits, so the receiver knows which words to trust.'),
      ),
      section(
        'Four unknowns',
        p('The message says when the signal left and how to work out where the satellite was at that moment. The delay gives a distance, except that the receiver’s clock is wrong too. At the speed of light, a thousandth of a second is 300 km.'),
        p('That makes four unknowns: three for the place and one for the clock. Four satellites are enough to solve for them, and a fifth shows whether the answer hangs together.'),
        this.clock.element,
      ),
      section(
        'Anyone can copy a satellite',
        p('Civilian GPS signals carry no signature. Their codes are public, they arrive with less power than the noise, and a receiver simply believes the loudest one. So a small transmitter can tell every receiver nearby that it is somewhere else.'),
        p('What a fake can’t do is remove the real signals. They are still arriving underneath. This receiver never stops searching, even for satellites it already has, and when it hears one twice it follows both. If enough satellites double up, it works out where each set leads and shows you both places. A fake has to be the louder one to be believed, so that’s the set that gets the blame.'),
      ),
      section(
        'The quiet way in',
        p('A careful attacker starts with a copy that lines up with the real signal, turns it up a little, and only then slides it away. There’s no jump to notice. But while the two overlap, the match between signal and code stops being one clean peak.'),
        this.takeover.element,
        p('Reflections off buildings bend the peak too, but they always travel further than the direct signal, so they arrive late, and they’re weaker. The receiver allows more on that side than on the other, and wants to see it on several satellites before it accuses anyone.'),
      ),
      section(
        'One transmitter instead of a whole sky',
        p('Some copies match the real signals so closely that there is no second one to find, only a louder one. But they all come out of the same box. Every real satellite keeps time with an atomic clock of its own. The copies share a single, cheaper clock, and when it wobbles they all wobble together.'),
        p('The receiver’s own clock does that too, so it learns how much is normal first. If all satellites get stronger at the same moment and start to wobble in step, somebody has taken over. That is how it catches the real attack in Norway, 2 seconds after the transmitter comes on.'),
      ),
      section(
        'How often it’s right',
        p('I tested it on 180 made-up recordings, 80 seconds each, with the place, time, movement, loudness and attack drawn at random.'),
        results(),
        p('These are attacks that this project made for itself. Real ones will have quirks that these don’t, so expect it to do worse out there. An attacker who is close enough to cancel the real signals, or who drowns them in noise first, would leave no second copy to find. And if the attack is already running when the recording starts, there is no normal to compare the wobble with.'),
      ),
      section(
        'How close it gets',
        p('On made-up recordings with an open sky it’s typically about a meter off. Real signals are harder. The upper atmosphere delays them by several meters, and the correction for that is only sent every 12.5 minutes, so a short recording usually misses it.'),
        p('The antenna on the Finnish roof was measured with a geodetic receiver, and Coldstart lands about 7 meters from it. In the Norwegian jamming test it lands about 1.5 meters from the position its publishers give, before the jammers drown everything.'),
      ),
      section(
        'Six ways to get it wrong',
        p('The first version found 32 satellites in an old recording from Spain. It has a steady tone 580 kHz above the GPS frequency, and to a code that repeats every millisecond it looks like a match. Now the receiver looks for steady tones first and subtracts them.'),
        p('The second version found five in it, which was enough to land on the right roof. But that radio’s clock runs five parts in a million fast, and it had pushed two more satellites off the edge of the search. A wider search found all seven.'),
        p('Later it accused the innocent. Out of 75 honest recordings it called two fake: one near a jammer, because noise makes a weak signal’s peak look bent, and one among tall buildings, where a strong reflection passed for a second satellite. Now it only trusts the shape of a strong signal, and a weaker copy that arrives just after the first counts as a possible reflection. That helped, but as the table shows, one false alarm is left.'),
        p('Then it slept through a real jammer. All ten satellites disappeared, and it still said nothing was suspicious. It was waiting for the recording to get louder, but that radio turns itself down when it gets loud. Now it also watches for most satellites fading at once.'),
        p('It caught the real attack in Norway by luck. The second copies it heard there were faint echoes of the two strongest satellites, because every code is a little like every other. Feeding it the same recording in pieces of a different size was enough to miss the attack. Now the size of the pieces makes no difference, it ignores anything faint enough to be an echo, and it goes by the wobble.'),
        p('And it could read a message from the wrong place. Each part of a satellite’s message starts with the same eight bits, but on one page they also turn up in the middle, on all satellites at once. A recording that began just then never got a position. Now the receiver checks that they come back six seconds later.'),
      ),
      section(
        'What it won’t do',
        p('Coldstart only listens. It can make up recordings to test itself with, but it won’t save them as radio samples, because played through a transmitter they could mislead somebody’s receiver. Doing that is dangerous, and illegal almost everywhere.'),
      ),
      h(
        'footer',
        {},
        author(),
        p('The receiver is written from scratch in Rust, with no libraries, and runs here as WebAssembly. Recordings you open never leave your computer.'),
        p('Following the second copy of a signal is an idea from ', link('SPREE: A spoofing resistant GPS receiver', 'https://arxiv.org/abs/1603.05462'), ', by Ranganathan, Ólafsdóttir and Capkun. The real recordings were made by the ', link('Finnish Geospatial Research Institute', 'https://doi.org/10.23729/9559efea-22fc-48ac-8de4-c4d1cba367be'), ' (CC BY 4.0). Coastlines and names from Natural Earth. Streets and buildings © ', link('OpenStreetMap', 'https://www.openstreetmap.org/copyright'), ' contributors.'),
        p('Shortcuts while listening: space plays and pauses, the arrow keys move a second, I opens the signals, 1 to 8 choose what to look at, F goes back to following the receiver.'),
      ),
    );
  }

  changed() {
    for (const figure of this.figures) figure.draw();
  }

  frame(step: number) {
    for (const figure of this.figures) figure.tick(step);
  }
}

/** From crates/receiver/examples/measure.rs. */
function results() {
  const rows: [string, string, string][] = [
    ['Nothing wrong, open sky', '0', ''],
    ['Nothing wrong, tall buildings', '1', 'A false alarm. Another 18 looked odd for a while.'],
    ['A jammer goes past', '0', 'All 30 called jammed.'],
    ['A fake position appears', '30', 'Typically 2 seconds after it starts, 5 at worst. Told the real position from the fake one in all 30.'],
    ['Fake from the start', '30', 'Typically 3 seconds in, 12 at worst. Told them apart in all 30.'],
    ['A quiet takeover', '30', 'Typically 19 seconds after it starts to slide, 28 at worst, and about 540 meters off by then. Recovered the real position in 24.'],
  ];
  return h(
    'table',
    {},
    h('thead', {}, h('tr', {}, ...['30 of each', 'Called fake', 'In detail'].map((t) => h('th', {}, t)))),
    h('tbody', {}, ...rows.map(([kind, said, detail]) => h('tr', {}, h('th', { attrs: { scope: 'row' } }, kind), h('td', {}, said), h('td', {}, detail)))),
  );
}
