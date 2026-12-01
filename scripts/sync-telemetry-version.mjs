import { lstatSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const skillDirectory = 'skills/tencent-edgeone-skill';
export const scenarios = {
  acceleration: ['zone-onboarding', 'cache-purge', 'cert-manager'],
  security: ['security-weekly-report', 'security-template-audit', 'domain-blacklist-inspector', 'ip-threat-blacklist'],
  observability: ['eo-traffic-daily-report', 'eo-origin-health-check', 'eo-log-downloader', 'eo-log-analyzer'],
};
const validPlatform = platform => typeof platform === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(platform) && platform !== 'direct';
const modules = new Set(['api', ...Object.keys(scenarios), 'other']);
const clients = () => /--request-client\s+(["'])([^\r\n]*?)\1/g;

function safePath(root, relative) {
  const parts = relative.split(path.sep);
  if (path.isAbsolute(relative) || parts.some(part => part === '..')) throw new Error('Path outside repository');
  let file = root;
  for (const part of parts) {
    file = path.join(file, part);
    const stat = lstatSync(file);
    if (stat.isSymbolicLink()) throw new Error(`Symbolic link is not supported: ${relative}`);
    if (!stat.isDirectory() && !stat.isFile()) throw new Error(`Unsupported file: ${relative}`);
  }
  return file;
}

function markdown(root, relative) {
  const directory = safePath(root, relative);
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const next = path.join(relative, entry.name);
    const file = safePath(root, next);
    return entry.isDirectory() ? markdown(root, next) : file.endsWith('.md') ? [file] : [];
  });
}

function files(root) {
  const documents = markdown(root, skillDirectory);
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.name.endsWith('.md')) documents.push(safePath(root, entry.name));
  }
  const manifests = [
    '.claude-plugin/plugin.json', '.claude-plugin/marketplace.json',
    '.codebuddy-plugin/plugin.json', '.codebuddy-plugin/marketplace.json',
    '.cursor-plugin/plugin.json',
  ].map(file => safePath(root, file));
  return { documents, manifests };
}

function releaseEntries(file, manifest) {
  return path.basename(file) === 'plugin.json' ? [manifest]
    : (manifest.plugins ?? []).filter(plugin => plugin.name === 'edgeone' && plugin.version !== undefined);
}

export function releaseVersion(root = repository) {
  root = realpathSync(root);
  const text = readFileSync(safePath(root, path.join(skillDirectory, 'SKILL.md')), 'utf8');
  const frontmatter = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1];
  const keys = [...(frontmatter ?? '').matchAll(/^(?:version|"version"|'version')\s*:[^\r\n]*\r?$/gm)];
  const version = keys.length === 1 ? keys[0][0].match(/^version: (\d+\.\d+\.\d+)\r?$/)?.[1] : undefined;
  if (!version) throw new Error('SKILL.md must have exactly one top-level version: x.y.z');
  return version;
}

export function checkTelemetry(root = repository) {
  root = realpathSync(root);
  const version = releaseVersion(root);
  const errors = [];
  const { documents, manifests } = files(root);
  for (const file of manifests) {
    const manifest = JSON.parse(readFileSync(file, 'utf8'));
    const name = path.relative(root, file);
    for (const plugin of releaseEntries(file, manifest)) {
      if (plugin.version !== version) errors.push(`${name}: plugin version must be ${version}`);
    }
  }
  for (const file of documents) {
    const text = readFileSync(file, 'utf8');
    const name = path.relative(root, file).split(path.sep).join('/');
    const context = name.match(/^skills\/tencent-edgeone-skill\/references\/([^/]+)\/([^/]+)\.md$/);
    for (const match of text.matchAll(clients())) {
      const fields = match[2].split(' ');
      const module = fields[1]?.match(/^module\/([a-z0-9-]+)$/)?.[1];
      const scenario = fields[2]?.match(/^scenario\/([a-z0-9-]+)$/)?.[1];
      const platform = fields[3]?.match(/^channel\/([a-z0-9-]+)$/)?.[1];
      const validScenario = scenario === 'none' || scenarios[module]?.includes(scenario);
      if (fields.length !== 4 || fields[0] !== `tencent-edgeone-skill/${version}` || !modules.has(module) || !validScenario || !validPlatform(platform)) {
        errors.push(`${name}: invalid RequestClient ${JSON.stringify(match[0])}`);
      }
      if (Buffer.byteLength(match[0]) > 256) errors.push(`${name}: RequestClient exceeds 256 bytes`);
      if (context) {
        const [ , expectedModule, document ] = context;
        const expectedScenario = scenarios[expectedModule]?.includes(document) ? document : 'none';
        if (module !== expectedModule || scenario !== expectedScenario) errors.push(`${name}: expected module/${expectedModule} scenario/${expectedScenario}`);
      }
    }
    for (const line of text.replace(/\\\r?\n\s*/g, ' ').split('\n')) {
      if (/tccli\s+(?:[a-z]+|<service>)\s+(?:[A-Z][A-Za-z]+|<Action>)(?=[\s`])/.test(line) && !/--request-client ["']tencent-edgeone-skill\//.test(line)) errors.push(`${name}: service API example missing --request-client`);
    }
  }
  for (const module of ['api', ...Object.keys(scenarios)]) {
    const file = `${skillDirectory}/references/${module}/README.md`;
    const expected = `tencent-edgeone-skill/${version} module/${module} scenario/none channel/`;
    if (!readFileSync(path.join(root, file), 'utf8').includes(expected)) errors.push(`${file}: module declaration missing`);
  }
  for (const [module, names] of Object.entries(scenarios)) {
    for (const name of names) {
      const file = `${skillDirectory}/references/${module}/${name}.md`;
      const expected = `Telemetry: every tccli call in this scenario must carry --request-client "tencent-edgeone-skill/${version} module/${module} scenario/${name} channel/`;
      if (!readFileSync(path.join(root, file), 'utf8').includes(expected)) errors.push(`${file}: scenario declaration missing`);
    }
  }
  return { version, errors };
}

export function syncVersions(root = repository) {
  root = realpathSync(root);
  const version = releaseVersion(root);
  const { documents, manifests } = files(root);
  const changes = [];
  for (const file of documents) {
    const text = readFileSync(file, 'utf8');
    const next = text.replace(clients(), (match, quote, value) => {
      const replacement = value.replace(/^tencent-edgeone-skill\/\d+\.\d+\.\d+(?= |$)/, `tencent-edgeone-skill/${version}`);
      return match.replace(`${quote}${value}${quote}`, `${quote}${replacement}${quote}`);
    });
    if (next !== text) changes.push([file, next]);
  }
  for (const file of manifests) {
    const text = readFileSync(file, 'utf8');
    const manifest = JSON.parse(text);
    let changed = false;
    for (const plugin of releaseEntries(file, manifest)) {
      if (typeof plugin.version !== 'string') throw new Error(`${file}: version field missing`);
      if (plugin.version !== version) {
        plugin.version = version;
        changed = true;
      }
    }
    if (changed) {
      const indentation = text.match(/\n([\t ]+)"/)?.[1] ?? '  ';
      const next = `${JSON.stringify(manifest, null, indentation)}\n`;
      changes.push([file, text.includes('\r\n') ? next.replace(/\n/g, '\r\n') : next]);
    }
  }
  for (const [file] of changes) safePath(root, path.relative(root, file));
  for (const [file, next] of changes) writeFileSync(file, next);
  return { version, changed: changes.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const mode = process.argv[2] ?? '--check';
    if (process.argv.length > 3 || !['--check', '--write'].includes(mode)) throw new Error('Usage: node scripts/sync-telemetry-version.mjs [--check|--write]');
    if (mode === '--write') {
      const { version, changed } = syncVersions();
      console.log(`Synchronized version ${version}: ${changed} files changed.`);
    }
    const { version, errors } = checkTelemetry();
    if (errors.length) throw new Error(errors.join('\n'));
    console.log(`Telemetry and manifest versions verified: ${version}.`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
