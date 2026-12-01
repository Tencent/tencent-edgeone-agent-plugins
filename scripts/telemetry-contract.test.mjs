import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { checkTelemetry, releaseVersion, syncVersions } from './sync-telemetry-version.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const skillRoot = path.join(root, 'skills/tencent-edgeone-skill');
const read = file => readFileSync(path.join(skillRoot, file), 'utf8');
const version = read('SKILL.md').match(/^version: (\d+\.\d+\.\d+)$/m)?.[1];
const scenarios = {
  acceleration: ['zone-onboarding', 'cache-purge', 'cert-manager'],
  security: ['security-weekly-report', 'security-template-audit', 'domain-blacklist-inspector', 'ip-threat-blacklist'],
  observability: ['eo-traffic-daily-report', 'eo-origin-health-check', 'eo-log-downloader', 'eo-log-analyzer'],
};
const platformNames = ['workbuddy', 'claude', 'codex', 'cursor', 'codebuddy', 'qoder', 'gemini-cli', 'opencode', 'openclaw', 'unknown'];
const value = (module, scenario = 'none', channel = 'unknown') => `tencent-edgeone-skill/${version} module/${module} scenario/${scenario} channel/${channel}`;

function markdown(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(directory, entry.name);
    return entry.isDirectory() ? markdown(file) : file.endsWith('.md') ? [file] : [];
  });
}

test('all plugin versions and RequestClient values match the skill frontmatter', () => {
  assert.ok(version);
  for (const name of ['.claude-plugin', '.codebuddy-plugin', '.cursor-plugin']) {
    assert.equal(JSON.parse(readFileSync(path.join(root, name, 'plugin.json'), 'utf8')).version, version, name);
  }
  for (const file of markdown(skillRoot)) {
    const text = readFileSync(file, 'utf8');
    for (const match of text.matchAll(/--request-client\s+(["'])([^\r\n]*?)\1/g)) {
      const segments = match[2].split(' ');
      assert.equal(segments.length, 4, `${file}: ${match[0]}`);
      assert.equal(segments[0], `tencent-edgeone-skill/${version}`);
      assert.match(segments[1], /^module\/(api|acceleration|security|observability|other)$/);
      assert.match(segments[2], /^scenario\/[a-z0-9-]+$/);
      assert.match(segments[3], /^channel\/[a-z0-9]+(?:-[a-z0-9]+)*$/);
      assert.notEqual(segments[3], 'channel/direct');
      const module = segments[1].slice(7);
      const scenario = segments[2].slice(9);
      if (scenario !== 'none') assert.ok(scenarios[module]?.includes(scenario), match[0]);
    }
  }
});

test('every scenario and module entry declares its fixed RequestClient value', () => {
  for (const [module, names] of Object.entries(scenarios)) {
    assert.ok(read(`references/${module}/README.md`).includes(value(module)));
    for (const name of names) {
      const text = read(`references/${module}/${name}.md`);
      assert.ok(text.includes(`Telemetry: every tccli call in this scenario must carry --request-client "${value(module, name)}"`), name);
    }
  }
});

test('entry rules preserve the originating scenario and resolve channel from the calling platform', () => {
  const entry = read('SKILL.md');
  const api = read('references/api/README.md');
  assert.match(entry, /## Telemetry/);
  assert.match(entry, /including calls made while consulting files under references\/api\//);
  assert.match(entry, /Keep the version segment exactly as written/);
  assert.match(entry, /channel: the platform executing the current tccli call/);
  assert.match(entry, /Do not infer the platform from the model/);
  assert.match(entry, /unknown.*cannot.*confirm|cannot.*confirm.*unknown/);
  assert.doesNotMatch(entry, /installed copy|distribution source|channel\/direct|Keep the version and channel segments/);
  for (const platform of platformNames) assert.ok(entry.includes(platform), platform);
  assert.match(entry, /no scenario.*scenario\/none|not following any scenario document.*scenario\/none/s);
  for (const names of Object.values(scenarios)) for (const name of names) assert.ok(entry.includes(name));
  assert.match(api, /if you arrived here from a scenario document, keep using that scenario's --request-client value/);
  for (const file of ['auth.md', 'dnspod-integration.md']) assert.match(read(`references/api/${file}`), /scenario.*value|scenario.*RequestClient/s);
  assert.match(read('references/observability/eo-log-downloader.md'), /auxiliary reference.*keep.*originating.*scenario/s);
});

test('service API examples carry RequestClient but local auth and version commands are unchanged', () => {
  let calls = 0;
  for (const file of markdown(skillRoot)) {
    const text = readFileSync(file, 'utf8').replace(/\\\r?\n\s*/g, ' ');
    for (const line of text.split('\n')) {
      if (/tccli\s+(?:[a-z]+|<service>)\s+(?:[A-Z][A-Za-z]+|<Action>)(?=[\s`])/.test(line)) {
        calls++;
        assert.match(line, /--request-client "tencent-edgeone-skill\/[0-9.]+ module\/[a-z]+ scenario\/[a-z0-9-]+ channel\/[a-z0-9-]+"/, file);
      }
      assert.doesNotMatch(line, /tccli (?:auth (?:login|logout)|--version)[^`\n]*--request-client/, file);
    }
  }
  assert.equal(calls, 7, 'two API templates, two probes, DNSPod query, CAM role creation, and report account query');
  assert.match(read('references/api/README.md'), /pipx upgrade tccli 2>\/dev\/null \|\| brew upgrade tccli 2>\/dev\/null \|\| true/);
  assert.match(read('references/api/README.md'), /Unknown options: --request-client/);
});

function fixture(run) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'edgeone-telemetry-'));
  try {
    for (const file of ['skills', '.claude-plugin', '.codebuddy-plugin', '.cursor-plugin', 'README.md', 'README.zh-CN.md', 'INSTALL.md']) {
      cpSync(path.join(root, file), path.join(directory, file), { recursive: true });
    }
    return run(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test('a release bump synchronizes all versions without changing module, scenario, channel or CLI version', () => fixture(directory => {
  assert.deepEqual(checkTelemetry(directory).errors, []);
  const entry = path.join(directory, 'skills/tencent-edgeone-skill/SKILL.md');
  writeFileSync(entry, readFileSync(entry, 'utf8').replace(`version: ${version}`, 'version: 9.8.7'));
  assert.ok(checkTelemetry(directory).errors.length > 0);
  const installation = readFileSync(path.join(directory, 'skills/tencent-edgeone-skill/references/api/install.md'), 'utf8');
  const before = new Map(markdown(path.join(directory, 'skills')).map(file => [file, readFileSync(file, 'utf8')]));
  const result = syncVersions(directory);
  assert.equal(result.version, '9.8.7');
  assert.ok(result.changed > 3);
  assert.deepEqual(checkTelemetry(directory).errors, []);
  for (const [file, text] of before) {
    assert.equal(readFileSync(file, 'utf8'), text.replace(/tencent-edgeone-skill\/\d+\.\d+\.\d+/g, 'tencent-edgeone-skill/9.8.7'));
  }
  assert.equal(readFileSync(path.join(directory, 'skills/tencent-edgeone-skill/references/api/install.md'), 'utf8'), installation);
  assert.equal(syncVersions(directory).changed, 0);
}));

test('checker rejects missing segments, invalid scenarios, wrong module, invalid platform and missed API examples', () => fixture(directory => {
  const file = path.join(directory, 'skills/tencent-edgeone-skill/references/acceleration/cache-purge.md');
  const original = readFileSync(file, 'utf8');
  for (const replacement of [
    value('acceleration'),
    `tencent-edgeone-skill/${version} module/acceleration`,
    value('acceleration', 'unknown-scenario'),
    value('security', 'cache-purge'),
    value('acceleration', 'cache-purge', 'invalid_platform'),
    value('acceleration', 'cache-purge', 'direct'),
    value('acceleration', 'cache-purge', 'Claude'),
    `${value('acceleration', 'cache-purge')} extra`,
    `${value('acceleration', 'cache-purge')} channel/claude-code`,
    value('acceleration', 'cache-purge').replace(' module/', '  module/'),
  ]) {
    writeFileSync(file, original.replace(value('acceleration', 'cache-purge'), replacement));
    assert.ok(checkTelemetry(directory).errors.length > 0, replacement);
    syncVersions(directory);
    assert.ok(checkTelemetry(directory).errors.length > 0, 'version sync must not repair scenario or channel');
  }
  writeFileSync(file, `${original}\n\`tccli teo DescribeZones\`\n`);
  assert.ok(checkTelemetry(directory).errors.some(error => error.includes('missing --request-client')));
  writeFileSync(file, original);
  const api = path.join(directory, 'skills/tencent-edgeone-skill/references/api/README.md');
  const apiText = readFileSync(api, 'utf8');
  writeFileSync(api, apiText.replace(value('api'), `${value('api')} extra`));
  assert.ok(checkTelemetry(directory).errors.some(error => error.includes('invalid RequestClient')), 'validate the entire quoted value, not its four-segment prefix');
  writeFileSync(api, apiText.replaceAll(`tccli teo <Action> --request-client "${value('api')}"`, 'tccli teo <Action>'));
  assert.ok(checkTelemetry(directory).errors.some(error => error.includes('missing --request-client')));
}));

test('release source must be the single top-level version, not a nested metadata version', () => fixture(directory => {
  const entry = path.join(directory, 'skills/tencent-edgeone-skill/SKILL.md');
  writeFileSync(entry, readFileSync(entry, 'utf8').replace(`version: ${version}`, `  version: ${version}`));
  assert.throws(() => releaseVersion(directory), /top-level version/);
}));

test('each calling platform is accepted without changing scenario or version', () => fixture(directory => {
  const file = path.join(directory, 'skills/tencent-edgeone-skill/references/acceleration/cache-purge.md');
  const original = readFileSync(file, 'utf8');
  for (const platform of [...platformNames, 'new-platform']) {
    const expected = original.replaceAll('channel/unknown', `channel/${platform}`);
    writeFileSync(file, expected);
    assert.deepEqual(checkTelemetry(directory).errors, [], platform);
    syncVersions(directory);
    assert.equal(readFileSync(file, 'utf8'), expected);
  }
}));

test('version sync changes only RequestClient and the target plugin release fields', () => fixture(directory => {
  const entry = path.join(directory, 'skills/tencent-edgeone-skill/SKILL.md');
  writeFileSync(entry, readFileSync(entry, 'utf8').replace(`version: ${version}`, 'version: 9.8.7'));
  const pluginFile = path.join(directory, '.claude-plugin/plugin.json');
  const plugin = JSON.parse(readFileSync(pluginFile, 'utf8'));
  plugin.metadata = { version: 'keep-nested' };
  writeFileSync(pluginFile, JSON.stringify(plugin, null, 4));
  const marketFile = path.join(directory, '.claude-plugin/marketplace.json');
  const market = JSON.parse(readFileSync(marketFile, 'utf8'));
  market.version = 'market-schema';
  market.plugins[0].version = version;
  market.plugins.push({ name: 'unrelated', version: 'other-release' });
  writeFileSync(marketFile, JSON.stringify(market, null, 4));
  const unrelatedFile = path.join(directory, '.claude-plugin/unrelated.json');
  const unrelated = '{"version":"unrelated-schema"}\n';
  writeFileSync(unrelatedFile, unrelated);
  const readme = path.join(directory, 'README.md');
  const readmeText = `${readFileSync(readme, 'utf8')}\nHistorical example: tencent-edgeone-skill/0.9.0\n`;
  writeFileSync(readme, readmeText);
  syncVersions(directory);
  assert.equal(JSON.parse(readFileSync(pluginFile, 'utf8')).metadata.version, 'keep-nested');
  const result = JSON.parse(readFileSync(marketFile, 'utf8'));
  assert.equal(result.version, 'market-schema');
  assert.equal(result.plugins[0].version, '9.8.7');
  assert.equal(result.plugins[1].version, 'other-release');
  assert.equal(readFileSync(unrelatedFile, 'utf8'), unrelated);
  assert.equal(readFileSync(readme, 'utf8'), readmeText);
  assert.deepEqual(checkTelemetry(directory).errors, []);
}));

test('duplicate top-level version keys fail even when only one is unquoted', () => fixture(directory => {
  const entry = path.join(directory, 'skills/tencent-edgeone-skill/SKILL.md');
  writeFileSync(entry, readFileSync(entry, 'utf8').replace(`version: ${version}`, `version: ${version}\nversion: "2.0.0"`));
  assert.throws(() => releaseVersion(directory), /top-level version/);
}));

test('linked skill or manifest paths are rejected before any source or external file is written', () => {
  for (const target of ['skills', 'skills/tencent-edgeone-skill', '.claude-plugin', '.claude-plugin/plugin.json']) {
    fixture(directory => {
      const external = mkdtempSync(path.join(os.tmpdir(), 'edgeone-outside-'));
      try {
        const entry = path.join(directory, 'skills/tencent-edgeone-skill/SKILL.md');
        writeFileSync(entry, readFileSync(entry, 'utf8').replace(`version: ${version}`, 'version: 9.8.7'));
        const link = path.join(directory, target);
        const before = readFileSync(path.join(directory, '.codebuddy-plugin/plugin.json'), 'utf8');
        const dest = path.join(external, 'target');
        cpSync(link, dest, { recursive: true });
        const checkFile = target.endsWith('plugin.json') ? dest
          : target === '.claude-plugin' ? path.join(dest, 'plugin.json')
          : path.join(dest, target === 'skills' ? 'tencent-edgeone-skill/SKILL.md' : 'SKILL.md');
        const externalBefore = readFileSync(checkFile, 'utf8');
        rmSync(link, { recursive: true });
        symlinkSync(dest, link);
        assert.throws(() => syncVersions(directory), /Symbolic link|outside repository/);
        assert.equal(readFileSync(path.join(directory, '.codebuddy-plugin/plugin.json'), 'utf8'), before);
        assert.equal(readFileSync(checkFile, 'utf8'), externalBefore);
      } finally {
        rmSync(external, { recursive: true, force: true });
      }
    });
  }
});
