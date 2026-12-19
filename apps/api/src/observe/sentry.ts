// Error reports and traces, sent to Sentry (or anything that speaks its
// protocol, such as GlitchTip) when SENTRY_DSN is set. Nothing is loaded
// without it.

type Sentry = typeof import("@sentry/node");
let sentry: Sentry | null = null;

/** What the reports may carry: no cookies, addresses, headers, bodies, query strings or values. */
const NOTHING = {
  userInfo: false,
  cookies: false,
  httpHeaders: { request: false, response: false },
  httpBodies: [],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
  frameContextLines: 5,
} satisfies import("@sentry/node").ExhaustiveDataCollection;

/** An address or a path without what follows the question mark. Other text stays as it is. */
export const withoutQuery = (text: string) => (/^(\/|https?:)/.test(text) ? text.split(/[?#]/)[0] : text);

/** Call before Fastify and pg are imported: they are traced by changing them as they load. */
export async function startReporting(service: "api" | "worker", env: NodeJS.ProcessEnv = process.env) {
  if (!env.SENTRY_DSN) return;
  sentry = await import("@sentry/node");
  const rate = Number(env.SENTRY_TRACES_RATE || 0.05);
  sentry.init({
    dsn: env.SENTRY_DSN,
    environment: env.SENTRY_ENVIRONMENT || env.NODE_ENV || "development",
    release: env.RELEASE || undefined,
    serverName: service,
    tracesSampleRate: rate >= 0 && rate <= 1 ? rate : 0.05,
    // Webhook receivers and TzKT have no use for our trace numbers.
    tracePropagationTargets: [],
    ignoreSpans: [/\/(health|ready|metrics)$/],
    dataCollection: NOTHING,
    // The path still comes with its query string, where links to private files keep their signature.
    beforeSendSpan(span) {
      const all = span.attributes as Record<string, unknown> | undefined;
      for (const [k, v] of Object.entries(all ?? {})) if (typeof v === "string") all![k] = withoutQuery(v);
      return span;
    },
    beforeSend(event) {
      if (event.request?.url) event.request.url = withoutQuery(event.request.url);
      delete event.request?.query_string;
      return event;
    },
  });
  sentry.setTag("service", service);
}

/** Tell Sentry about an error that was handled here, but that we should know of. */
export function report(err: unknown, tags: Record<string, string> = {}) {
  sentry?.captureException(err, { tags });
}

/** Send what is waiting, before the process ends. */
export const flushReports = async () => void (await sentry?.flush(2_000));
