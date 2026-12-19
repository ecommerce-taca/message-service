import { generateUuidV7, isValidUuidV7 } from '../../src/common/utils/uuidv7';

describe('UUIDv7 Generator (DB Spec §1)', () => {
  it('generates valid RFC 9562 UUIDv7 strings that are monotonically ordered', () => {
    const ids = Array.from({ length: 50 }, () => generateUuidV7());
    for (const id of ids) {
      expect(isValidUuidV7(id)).toBe(true);
    }
    const unique = new Set(ids);
    expect(unique.size).toBe(50);

    const sorted = [...ids].sort();
    expect(ids).toEqual(sorted);
  });
});
