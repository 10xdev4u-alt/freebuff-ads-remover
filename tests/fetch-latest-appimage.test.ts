import { describe, it, expect } from 'vitest';
import * as fetchModRaw from '../scripts/fetch-latest-appimage.mjs';
const normalizeVersion = fetchModRaw.normalizeVersion;
const compareVersions = fetchModRaw.compareVersions;
const pickAppImageAsset = fetchModRaw.pickAppImageAsset;
const pickManifestAsset = fetchModRaw.pickManifestAsset;

const assets = [
  { name: 'Freebuff-0.0.208-linux-arm64.AppImage' },
  { name: 'Freebuff-0.0.208-linux-x86_64.AppImage' },
  { name: 'Freebuff-0.0.208-linux-amd64.deb' },
];

describe('fetch-latest-appimage', () => {
  it('normalizes a leading v', () => {
    expect(normalizeVersion('v0.0.201')).toBe('0.0.201');
    expect(normalizeVersion('0.0.201')).toBe('0.0.201');
  });
  it('compares numeric versions', () => {
    expect(compareVersions('0.0.99', '0.0.201')).toBeLessThan(0);
    expect(compareVersions('0.0.201', '0.0.201')).toBe(0);
    expect(compareVersions('0.0.202', '0.0.201')).toBeGreaterThan(0);
  });

  it('picks the x86_64 AppImage on a x64 host', () => {
    expect(pickAppImageAsset(assets, 'x64')?.name).toBe('Freebuff-0.0.208-linux-x86_64.AppImage');
  });

  it('picks the arm64 AppImage on an arm64 host', () => {
    expect(pickAppImageAsset(assets, 'arm64')?.name).toBe('Freebuff-0.0.208-linux-arm64.AppImage');
  });

  it('never downloads the other architecture when only that one exists', () => {
    const armOnly = [{ name: 'Freebuff-0.0.208-linux-arm64.AppImage' }];
    expect(pickAppImageAsset(armOnly, 'x64')).toBeNull();
    const x64Only = [{ name: 'Freebuff-0.0.208-linux-x86_64.AppImage' }];
    expect(pickAppImageAsset(x64Only, 'arm64')).toBeNull();
  });

  it('falls back to an AppImage with no architecture token', () => {
    const unlabelled = [{ name: 'Freebuff-0.0.208.AppImage' }];
    expect(pickAppImageAsset(unlabelled, 'x64')?.name).toBe('Freebuff-0.0.208.AppImage');
  });

  it('picks the sha512 manifest that matches the selected architecture', () => {
    const manifests = [
      { name: 'Freebuff-0.0.208-linux-x64.yml' },
      { name: 'Freebuff-0.0.208-linux-arm64.yml' },
    ];
    expect(pickManifestAsset(manifests, 'Freebuff-0.0.208-linux-x86_64.AppImage')?.name)
      .toBe('Freebuff-0.0.208-linux-x64.yml');
    expect(pickManifestAsset(manifests, 'Freebuff-0.0.208-linux-arm64.AppImage')?.name)
      .toBe('Freebuff-0.0.208-linux-arm64.yml');
  });
});
