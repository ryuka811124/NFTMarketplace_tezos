// Errors while the web server builds a page, sent to Sentry when SENTRY_DSN is set.

import type { Instrumentation } from "next";

export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  if (process.env.NEXT_RUNTIME !== "nodejs" || !process.env.SENTRY_DSN) return;
  const { reportServerError } = await import("./lib/report-server");
  await reportServerError(error, { method: request.method, route: context.routePath });
};
