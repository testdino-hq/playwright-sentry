// No Playwright import here: the reporter uses this file and must not load the fixture.
export const MAX_LINK_TRACES = 20;
const ORG_SLUG = /^[a-z0-9][a-z0-9_-]*$/i;

/** The organization slug from `acme`, `acme.sentry.io` or `https://acme.sentry.io/`, or null when it is none of these. */
export function orgSlug(org: string): string | null {
  const slug = org
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '')
    .replace(/\.sentry\.io$/i, '');
  return ORG_SLUG.test(slug) ? slug : null;
}

export function sentrySearchUrl(org: string, traceIds: string[], sentryUrl?: string): string | null {
  const slug = orgSlug(org);
  if (!slug || traceIds.length === 0) return null;
  org = slug;
  // The newest ids only: a query of hundreds of ids makes a URL too long to open.
  const query = encodeURIComponent(`trace:[${traceIds.slice(-MAX_LINK_TRACES).join(',')}]`);
  if (!sentryUrl) return `https://${org}.sentry.io/issues/?query=${query}&statsPeriod=14d`;
  let host: URL;
  try {
    host = new URL(sentryUrl);
  } catch {
    return null;
  }
  if (host.protocol !== 'https:' && host.protocol !== 'http:') return null;
  return `${host.origin}${host.pathname.replace(/\/+$/, '')}/organizations/${org}/issues/?query=${query}&statsPeriod=14d`;
}

/** The org, and a self-hosted server's address, from a link `sentrySearchUrl` made. */
export function linkSource(link: string): { sentryOrg?: string; sentryUrl?: string } {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return {};
  }
  const hosted = /^(.*)\/organizations\/([^/]+)\/issues\/$/.exec(url.pathname);
  if (hosted) return { sentryOrg: hosted[2]!, sentryUrl: url.origin + hosted[1]! };
  return url.hostname.endsWith('.sentry.io') ? { sentryOrg: url.hostname } : {};
}
