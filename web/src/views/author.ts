/** Who made this, and where the code is. */

import { h } from '../dom';

const link = (text: string, href: string) => h('a', { href, target: '_blank', rel: 'noreferrer' }, text);

export function author() {
  return h(
    'p',
    { class: 'author' },
    h('span', {}, 'Built by ', link('Yonathan Woldemedhin', 'https://yonathanwold.com')),
    link('Code on GitHub', 'https://github.com/yonathanwold/coldstart'),
    link('LinkedIn', 'https://www.linkedin.com/in/yonathan-woldemedhin/'),
  );
}
