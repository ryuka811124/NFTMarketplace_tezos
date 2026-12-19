// `npm start`: the API. Error reporting has to start before anything it watches is loaded.

import { startReporting } from "./observe/sentry";

await startReporting("api");
await import("./serve");
