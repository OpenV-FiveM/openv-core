import { describe, expect, it } from 'vitest';
import { redact, redactText } from './redact.ts';

describe('support bundle redaction', () => {
  it('removes secrets, identifiers and addresses from text', () => {
    expect(redactText('hook https://discord.com/api/webhooks/123/abc-DEF failed')).toBe(
      'hook [webhook] failed',
    );
    expect(redactText('mysql://root:pw@localhost/openv')).toBe('[connection string]');
    expect(redactText('user=root;password=hunter2;database=openv')).toBe(
      '[connection setting];[connection setting];[connection setting]',
    );
    expect(redactText('joined license:abc123 from 192.168.1.20:30120')).toBe('joined [identifier] from [ip]');
    expect(redactText('key cfxk_ABCdef123_x')).toBe('key [licence key]');
  });

  it('walks objects and drops secret-looking keys', () => {
    expect(
      redact({ a: ['steam:110000100000000'], nested: { webhookUrl: 'x', note: 'ok' }, n: 5, password: 'p' }),
    ).toEqual({
      a: ['[identifier]'],
      nested: { webhookUrl: '[redacted]', note: 'ok' },
      n: 5,
      password: '[redacted]',
    });
  });
});
