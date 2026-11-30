/** Shared origin for JSON requests and public certificate navigation. */
export function apiUrl(path: string): string {
  const base = import.meta.env.VITE_API_BASE_URL || `${window.location.protocol}//${window.location.hostname}:3901`;
  return `${base.replace(/\/$/, '')}${path}`;
}
