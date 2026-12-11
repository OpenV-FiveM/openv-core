import { describe, expect, it } from 'vitest';
import { foreignTables, tablesCreated } from './ownership.ts';

describe('table ownership', () => {
  it('finds created tables', () => {
    expect(
      tablesCreated(
        'create table if not exists `ov_gov_societies` (id INT);\ncreate table ov_gov_members (x INT)',
      ),
    ).toEqual(['ov_gov_societies', 'ov_gov_members']);
  });

  it('flags tables the caller does not own', () => {
    const owned = new Set(['ov_gov_societies']);
    expect(foreignTables('select * from ov_gov_societies WHERE id = ?', owned)).toEqual([]);
    expect(
      foreignTables('select s.id from ov_gov_societies s JOIN OV_CHARACTERS c ON c.id = s.owner', owned),
    ).toEqual(['ov_characters']);
  });
});
