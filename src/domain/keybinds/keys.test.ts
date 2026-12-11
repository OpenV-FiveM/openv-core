import { describe, expect, it } from 'vitest';
import { keyName } from './keys.ts';

describe('keyName', () => {
  it('reads letters, sprites and ranges', () => {
    expect(keyName('t_G')).toBe('G');
    expect(keyName('b_1003')).toBe('Enter');
    expect(keyName('b_109')).toBe('Mouse Right');
    expect(keyName('b_170')).toBe('F1');
    expect(keyName('b_181')).toBe('F12');
    expect(keyName('b_139')).toBe('Numpad 3');
    expect(keyName('b_9999')).toBe('?');
  });
});
