import * as Sentry from "@sentry/node";

let started = false;

/** The route is sent, such as /item/[slug]/[id], and nothing about the visitor. */
export async function reportServerError(error: unknown, tags: { method: string; route: string }) {
  if (!started) {
    started = true;
    Sentry.init({
      dsn: process.env.SENTRY_DSN,
      environment: process.env.SENTRY_ENVIRONMENT || process.env.NODE_ENV,
      release: process.env.RELEASE || undefined,
      serverName: "web",
      // Only what is captured below: Next.js handles its own errors.
      defaultIntegrations: false,
      dataCollection: { userInfo: false, cookies: false, httpHeaders: { request: false, response: false }, httpBodies: [], urlQueryParams: false, stackFrameVariables: false },
    });
  }
  Sentry.captureException(error, { tags: { service: "web", ...tags } });
  await Sentry.flush(2_000);
}
