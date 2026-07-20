/**
 * Resolves files from Vite's public directory under the configured deployment
 * base path. Keep runtime assets subpath-safe without hard-coding a host.
 */
export function runtimeAssetUrl(assetPath: string): string {
  const baseUrl = (import.meta as ImportMeta & { env: { BASE_URL: string } }).env.BASE_URL;
  return `${baseUrl}${assetPath.replace(/^\/+/, "")}`;
}
