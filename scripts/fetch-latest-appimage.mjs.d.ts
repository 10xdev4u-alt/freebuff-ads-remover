export interface ReleaseAsset {
  name: string;
  [key: string]: unknown;
}
export function normalizeVersion(v: unknown): string;
export function compareVersions(a: unknown, b: unknown): number;
export function isMain(metaUrl: string, argv1: string | undefined): boolean;
export function pickAppImageAsset(assets: ReleaseAsset[], arch?: string): ReleaseAsset | null;
export function pickManifestAsset(assets: ReleaseAsset[], appImageName: string): ReleaseAsset | null;
