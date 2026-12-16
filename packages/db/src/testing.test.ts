import { describe, expect, it } from 'vitest';
import { assertTestDatabaseUrl, getTestDatabaseUrl } from './testing.js';

const LOCAL_TEST_URL = 'postgresql://hooklens:hooklens@localhost:5432/hooklens_test';

describe('assertTestDatabaseUrl', () => {
  it.each([
    {
      name: 'a postgresql URL ending in _test',
      url: 'postgresql://hooklens:hooklens@localhost:5432/hooklens_test',
    },
    {
      name: 'a postgres URL with query parameters',
      url: 'postgres://user:pass@localhost:5432/ci_test?sslmode=disable',
    },
    {
      name: 'a hyphenated database name ending in _test',
      url: 'postgresql://user:pass@localhost:5432/team-hooklens_test',
    },
  ])('accepts $name', ({ url }) => {
    expect(assertTestDatabaseUrl(url)).toBe(url);
  });

  it.each([
    { name: 'a non-URL string', url: 'not-a-url' },
    { name: 'a non-Postgres protocol', url: 'mysql://localhost:3306/hooklens_test' },
    { name: 'an http URL', url: 'http://localhost:5432/hooklens_test' },
    {
      name: 'the development database name',
      url: 'postgresql://hooklens:hooklens@localhost:5432/hooklens',
    },
    {
      name: 'a name containing but not ending in _test',
      url: 'postgresql://localhost:5432/hooklens_test_backup',
    },
    { name: 'a missing database name', url: 'postgresql://localhost:5432/' },
    {
      name: 'a percent-encoded space',
      url: 'postgresql://user:pass@localhost:5432/team%20hooklens_test',
    },
    {
      name: 'a percent-encoded slash',
      url: 'postgresql://user:pass@localhost:5432/hooklens%2Fhooklens_test',
    },
    {
      name: 'a malformed percent escape',
      url: 'postgresql://user:pass@localhost:5432/hooklens%ZZ_test',
    },
    { name: 'a trailing slash', url: 'postgresql://localhost:5432/hooklens_test/' },
    { name: 'extra path segments', url: 'postgresql://localhost:5432/team/hooklens_test' },
    { name: 'a dot in the name', url: 'postgresql://localhost:5432/hook.lens_test' },
  ])('rejects $name', ({ url }) => {
    expect(() => assertTestDatabaseUrl(url)).toThrow();
  });
});

describe('getTestDatabaseUrl', () => {
  it('falls back to the local _test database when TEST_DATABASE_URL is unset', () => {
    expect(getTestDatabaseUrl({})).toBe(LOCAL_TEST_URL);
  });

  it('uses TEST_DATABASE_URL when it is set', () => {
    const url = 'postgresql://ci:ci@db:5432/pipeline_test';

    expect(getTestDatabaseUrl({ TEST_DATABASE_URL: url })).toBe(url);
  });

  it('refuses a non-test TEST_DATABASE_URL', () => {
    expect(() =>
      getTestDatabaseUrl({
        TEST_DATABASE_URL: 'postgresql://hooklens:hooklens@localhost:5432/hooklens',
      }),
    ).toThrow('Refusing to use a test database: name must match');
  });
});
