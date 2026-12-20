// Error reports from the browser, when NEXT_PUBLIC_SENTRY_DSN is set. Sentry's
// code is loaded only then, and is told to leave visitors' details out.

export const SENTRY_DSN = process.env.NEXT_PUBLIC_SENTRY_DSN || "";

type Client = typeof import("@sentry/browser");
let client: Promise<Client> | null = null;

const plain = (url: string) => url.split(/[?#]/)[0];

export function startReports() {
  if (!SENTRY_DSN || client) return;
  client = import("@sentry/browser").then((sentry) => {
    sentry.init({
      dsn: SENTRY_DSN,
      environment: process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT || process.env.NODE_ENV,
      release: process.env.NEXT_PUBLIC_RELEASE || undefined,
      dataCollection: { userInfo: false, cookies: false, httpHeaders: { request: false, response: false }, httpBodies: [], urlQueryParams: false, stackFrameVariables: false },
      tracePropagationTargets: [],
      // A wallet extension that fails is not a fault of the site.
      denyUrls: [/^[a-z-]+-extension:/],
      // Breadcrumbs record clicks and addresses visited: more than a report needs.
      maxBreadcrumbs: 0,
      beforeSend(event) {
        if (event.request?.url) event.request.url = plain(event.request.url);
        delete event.request?.headers;
        return event;
      },
    });
    return sentry;
  });
  client.catch(() => {});
}

/** Report an error that a page caught by itself. */
export function report(error: unknown) {
  void client?.then((sentry) => sentry.captureException(error)).catch(() => {});
}
