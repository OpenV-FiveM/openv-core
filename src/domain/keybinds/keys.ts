/** Instructional-button sprite ids (`b_<n>`) for keyboard and mouse, as readable key names. */
const NAMES: Record<number, string> = {
  100: 'Mouse 1',
  101: 'Mouse 2',
  102: 'Mouse 3',
  103: 'Mouse 4',
  104: 'Mouse 5',
  108: 'Mouse Left',
  109: 'Mouse Right',
  115: 'Scroll Up',
  116: 'Scroll Down',
  117: 'Scroll Wheel',
  130: 'Numpad -',
  131: 'Numpad +',
  132: 'Numpad .',
  133: 'Numpad /',
  134: 'Numpad *',
  135: 'Numpad Enter',
  194: 'Up',
  195: 'Down',
  196: 'Left',
  197: 'Right',
  198: 'Delete',
  199: 'Escape',
  200: 'Insert',
  201: 'End',
  1000: 'Left Shift',
  1001: 'Right Shift',
  1002: 'Tab',
  1003: 'Enter',
  1004: 'Backspace',
  1005: 'Print Screen',
  1006: 'Scroll Lock',
  1007: 'Pause',
  1008: 'Home',
  1009: 'Page Up',
  1010: 'Page Down',
  1011: 'Num Lock',
  1012: 'Caps Lock',
  1013: 'Left Ctrl',
  1014: 'Right Ctrl',
  1015: 'Left Alt',
  1016: 'Right Alt',
  1017: 'Menu',
  2000: 'Space',
};

/** `t_G` → `G`; `b_1003` → `Enter`; numpad 0–9 and F1–F24 by range; unknown sprites → `?`. */
export function keyName(raw: string): string {
  if (raw.startsWith('t_')) return raw.slice(2);
  const match = /^b_(\d+)$/.exec(raw);
  if (!match) return raw || '?';
  const n = Number(match[1]);
  if (n >= 136 && n <= 145) return `Numpad ${n - 136}`;
  if (n >= 170 && n <= 193) return `F${n - 169}`;
  return NAMES[n] ?? '?';
}
