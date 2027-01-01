import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

import { findDevMainPid, isSerpentDevElectronCommand } from '../../scripts/kill-stale-dev.mjs';

const root = path.win32.join('fixture', 'Serpent');
const ownExecutable = path.win32.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');

test('Windows dev cleanup matches only this checkout Electron binary', () => {
  assert.equal(isSerpentDevElectronCommand(`"${ownExecutable}" .`, root, 'win32'), true);
  assert.equal(isSerpentDevElectronCommand(`${ownExecutable} . --type=renderer`, root, 'win32'), true);
  assert.equal(isSerpentDevElectronCommand('"fixture\\Other\\electron.exe" .', root, 'win32'), false);
  assert.equal(isSerpentDevElectronCommand(`"${ownExecutable}.bak" .`, root, 'win32'), false);
  assert.equal(isSerpentDevElectronCommand(null, root, 'win32'), false);
});

test('E2E guard also recognizes only this checkout on macOS and Linux', () => {
  const posixRoot = 'fixture/Serpent';
  assert.equal(isSerpentDevElectronCommand(
    'fixture/Serpent/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron .',
    posixRoot, 'darwin',
  ), true);
  assert.equal(isSerpentDevElectronCommand(
    'fixture/Serpent/node_modules/electron/dist/electron .', posixRoot, 'linux',
  ), true);
  assert.equal(isSerpentDevElectronCommand(
    'fixture/Other/node_modules/electron/dist/electron .', posixRoot, 'linux',
  ), false);
});

test('terminal shutdown targets only the Electron main process in the launched group', () => {
  const checkout = 'fixture/Serpent Dev';
  const binary = checkout + '/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron';
  const snapshot = [
    '  111  101 ' + binary + ' .',
    '  210  200 node fixture/Serpent Dev/node_modules/.bin/electron-forge start',
    '  211  200 ' + binary + ' --type=utility',
    '  212  200 ' + binary.replace('MacOS/Electron', 'MacOS/Electron Helper') + ' --type=renderer',
    '  213  200 ' + binary + ' .',
  ].join('\n');
  assert.equal(findDevMainPid(snapshot, 200, checkout, 'darwin'), 213);
  assert.equal(findDevMainPid(snapshot, 300, checkout, 'darwin'), undefined);
  assert.equal(findDevMainPid(snapshot, 200, 'fixture/Other', 'darwin'), undefined);
  assert.equal(findDevMainPid('44 40 fixture/linux/node_modules/electron/dist/electron .', 40, 'fixture/linux', 'linux'), 44);
});
