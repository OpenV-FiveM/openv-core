import { describe, expect, it } from 'vitest';
import { foreignTables, tablesCreated } from './ownership.ts';

describe('table ownership', () => {
  it('finds created tables', () => {
    expect(
      tablesCreated(
        'create table if not exists `ov_test_things` (id INT);\ncreate table ov_test_members (x INT)',
      ),
    ).toEqual(['ov_test_things', 'ov_test_members']);
  });

  it('flags tables the caller does not own', () => {
    const owned = new Set(['ov_test_things']);
    expect(foreignTables('select * from ov_test_things WHERE id = ?', owned)).toEqual([]);
    expect(
      foreignTables('select s.id from ov_test_things s JOIN OV_CHARACTERS c ON c.id = s.owner', owned),
    ).toEqual(['ov_characters']);
  });
});
