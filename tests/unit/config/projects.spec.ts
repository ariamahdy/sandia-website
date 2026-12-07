import { expect, test } from '@playwright/test';
import { ConfigError } from '@config/env';
import { buildProjects } from '@config/projects';

const names = (aut: 'conduit' | 'uat', hasPrivate: boolean) => buildProjects({ aut, hasPrivate }).map((p) => p.name);

test('conduit registers unit, conduit-e2e and conduit-api', () => {
  expect(names('conduit', false)).toEqual(['unit', 'conduit-e2e', 'conduit-api']);
});

test('conduit-e2e runs in chromium', () => {
  const e2e = buildProjects({ aut: 'conduit', hasPrivate: false }).find((p) => p.name === 'conduit-e2e');
  expect(e2e?.use).toMatchObject({ browserName: 'chromium' });
});

test('private/ adds a uat-unit project for its component tests', () => {
  const uatUnit = buildProjects({ aut: 'conduit', hasPrivate: true }).find((p) => p.name === 'uat-unit');
  expect(uatUnit?.testDir).toBe('private/tests/unit');
  expect(names('uat', true)).toContain('uat-unit');
});

test('no uat-unit project without private/', () => {
  expect(names('conduit', false)).not.toContain('uat-unit');
});

test('uat without private/ fails with a clear error', () => {
  expect(() => buildProjects({ aut: 'uat', hasPrivate: false })).toThrow(ConfigError);
  expect(() => buildProjects({ aut: 'uat', hasPrivate: false })).toThrow(/private\//);
});

test('uat with private/ registers uat-e2e and uat-api', () => {
  expect(names('uat', true)).toEqual(expect.arrayContaining(['uat-e2e', 'uat-api']));
});

test('e2e projects start at a fixed window size that headed runs then maximize', () => {
  for (const aut of ['conduit', 'uat'] as const) {
    const e2e = buildProjects({ aut, hasPrivate: true }).find((p) => p.name === `${aut}-e2e`);
    expect(e2e?.use).toMatchObject({
      viewport: null,
      launchOptions: { args: ['--window-size=1920,1080'] },
    });
  }
});

test('uat e2e and mutating projects get a 60 s test timeout, conduit keeps the default', () => {
  const uat = buildProjects({ aut: 'uat', hasPrivate: true, mutating: true });
  expect(uat.find((p) => p.name === 'uat-e2e')?.timeout).toBe(60_000);
  expect(uat.find((p) => p.name === 'uat-mutating')?.timeout).toBe(60_000);
  expect(buildProjects({ aut: 'conduit', hasPrivate: false }).find((p) => p.name === 'conduit-e2e')?.timeout).toBeUndefined();
});

test('e2e projects skip @mutating tests', () => {
  const e2e = buildProjects({ aut: 'uat', hasPrivate: true }).find((p) => p.name === 'uat-e2e');
  expect(e2e?.grepInvert).toEqual(/@mutating/);
});

test('the mutating project is registered only when asked for', () => {
  expect(names('uat', true)).not.toContain('uat-mutating');
  const mutating = buildProjects({ aut: 'uat', hasPrivate: true, mutating: true }).find((p) => p.name === 'uat-mutating');
  expect(mutating).toMatchObject({ testDir: 'private/tests/e2e/uat', grep: /@mutating/ });
});

test('a proxy is set on every AUT project, and on no unit project', () => {
  const proxy = { server: 'http://proxy.example.test:8080', bypass: 'localhost' };
  const projects = buildProjects({ aut: 'uat', hasPrivate: true, mutating: true, proxy });
  for (const name of ['uat-e2e', 'uat-api', 'uat-mutating']) {
    expect(projects.find((p) => p.name === name)?.use, name).toMatchObject({ proxy });
  }
  for (const name of ['unit', 'uat-unit']) {
    expect(projects.find((p) => p.name === name)?.use ?? {}, name).not.toHaveProperty('proxy');
  }
});

test('no proxy option leaves every project without a proxy', () => {
  for (const project of buildProjects({ aut: 'conduit', hasPrivate: false })) {
    expect(project.use ?? {}, project.name).not.toHaveProperty('proxy');
  }
});
