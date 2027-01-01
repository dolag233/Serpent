import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import AdmZip from 'adm-zip';

const directory = fileURLToPath(new URL('../resources/bundled-plugins/', import.meta.url));
const { plugins } = JSON.parse(readFileSync(path.join(directory, 'manifest.json'), 'utf8'));
if (!plugins.length || new Set(plugins.map(entry => entry.pluginId)).size !== plugins.length) {
  throw new Error('Missing or duplicate bundled plugin declarations');
}
for (const entry of plugins) {
  const repo = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)$/.exec(entry.repository)?.[1];
  if (!repo || path.basename(entry.assetFileName) !== entry.assetFileName) throw new Error('Invalid bundled plugin source');
  const release = JSON.parse(execFileSync('gh', [
    'release', 'view', '--repo', repo, '--json', 'tagName,assets',
  ], { encoding: 'utf8' }));
  const asset = release.assets.find(item => item.name === entry.assetFileName);
  if (entry.releaseTag !== release.tagName || !asset || asset.digest !== 'sha256:' + entry.sha256) {
    throw new Error(entry.pluginId + ' needs the verified release ' + release.tagName + ' before distribution');
  }
  const archive = readFileSync(path.join(directory, entry.assetFileName));
  if (createHash('sha256').update(archive).digest('hex') !== entry.sha256) throw new Error('Bundled archive checksum mismatch');
  const plugin = JSON.parse(new AdmZip(archive).readAsText('serpent-plugin.json'));
  if (plugin.id !== entry.pluginId || plugin.version !== entry.version || 'v' + plugin.version !== release.tagName) {
    throw new Error('Unexpected plugin identity or version for ' + entry.pluginId);
  }
  console.log(plugin.id, plugin.version, 'verified');
}
