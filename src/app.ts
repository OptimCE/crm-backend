import "reflect-metadata";
import "./container/binding.js";
import express from "express";
import bodyParser from "body-parser";
import config from "config";

import { xss_middleware } from "./shared/middlewares/xss.middleware.js";
import init from "./shared/monitor/tracer.js";
import { errorHandler } from "./shared/middlewares/error.middleware.js";
import { AppDataSource } from "./shared/database/database.connector.js";
import { contextMiddleware } from "./shared/middlewares/context.js";
import { router } from "./index.routes.js";
import { realtime_stream_routes } from "./modules/realtime/api/realtime.stream.routes.js";
import { container } from "./container/di-container.js";
import type { IRealtimeHub } from "./shared/realtime/i-realtime.hub.js";
import i18next from "i18next";
import Backend from "i18next-fs-backend";
import * as middleware from "i18next-http-middleware";
import path from "path";
import { fileURLToPath } from "url";
import logger from "./shared/monitor/logger.js";
import { getRegulators } from "./modules/communities/shared/regulator.js";
import { assertKeyRules } from "./modules/keys/conformity/registry.js";
import { getAnnexCatalog } from "./modules/annexes_services/shared/annexes-catalog.js";
import { I18N_NAMESPACES } from "./shared/utils/i18n-namespaces.js";
import type { ExportNats } from "./shared/export/export-nats.js";
import { CrmExportConsumer } from "./modules/exports/crm/crm-export.consumer.js";
import { createCrmExportHandler } from "./modules/exports/crm/crm-export.handler.js";

// 1. Recreate __filename and __dirname for ESM
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
init(config.get("microservice_name"));

const app = express();
const port: number = config.get("server.port");
const host: string = config.get("server.host");
// const origin: string = config.get("allowed_origin");

const startServer = async (): Promise<void> => {
  try {
    // Fail fast if the shared regulator registry is missing/misconfigured.
    getRegulators();
    // Same for the rules its regulators set for allocation keys.
    assertKeyRules();
    // Same for the annex catalog and its per-deployment overrides
    // (ANNEX_CATALOG_ENABLE / ANNEX_CATALOG_DISABLE): an unknown feature name
    // refuses the boot instead of silently leaving an annex on. Also logs, once,
    // which annexes this deployment exposes.
    getAnnexCatalog();

    // Await the initialization of i18next

    await i18next
      .use(Backend)
      .use(middleware.LanguageDetector)
      .init({
        backend: {
          loadPath: path.join(__dirname, "../assets/{{lng}}/{{ns}}.json"),
        },
        // A namespace missing from this list renders its messages as raw keys.
        ns: [...I18N_NAMESPACES],
        defaultNS: "translation",
        fallbackLng: "en",
        preload: ["en", "fr", "nl"],
        saveMissing: true,
      });

    // app.use(cors(corsOptions));

    // MOUNTED FIRST, before every global middleware. This is the one route that
    // is reachable WITHOUT passing through KrakenD, so on this leg `x-user-id`
    // is client-controlled: running contextMiddleware() here would build an
    // authoritative-looking Context out of a forged header — the authentication
    // bypass, exactly. The handler needs no i18n, no body parsing, no ALS store
    // and no XSS sanitising, and each of those is one more chance for a
    // middleware to touch req/res in a way that breaks a stream.
    // See modules/realtime/api/realtime.stream.routes.ts.
    app.use("/realtime", realtime_stream_routes);

    app.use(middleware.handle(i18next));
    // A key lists every participant at every iteration, and a page of keys is evaluated in
    // one call: past the 100 kB default. nginx stops at 2 MB.
    app.use("/keys", bodyParser.json({ limit: "2mb" }));
    app.use(bodyParser.json());
    app.use(contextMiddleware());
    app.use(xss_middleware);
    app.use("/", router);
    app.use(errorHandler);

    // 4. Start Server only after translations are ready
    if (process.env.NODE_ENV !== "test") {
      await AppDataSource.initialize();
      // In the background: the API serves while NATS is away (an export made then stays
      // pending until the worker's sweep finds it).
      const exportNats = container.isBound("ExportNats") ? container.get<ExportNats>("ExportNats") : null;
      exportNats?.start();
      // The `crm` part of every export is written here, one at a time, once NATS is up.
      const crmExport = exportNats ? new CrmExportConsumer(exportNats, createCrmExportHandler(container)) : null;
      crmExport?.start();
      const server = app.listen(port, host, () => {
        logger.info({ operation: "startServer" }, `Express is listening at http://${host}:${port}`);
      });
      // Node's requestTimeout defaults to 300s and headersTimeout to 60s, and
      // BOTH are enforced by the server's connection-checking interval, which
      // destroys the socket — not by the socket's own inactivity timer. So the
      // `req.socket.setTimeout(0)` in the SSE handler does NOT disable them, and
      // a stream intended to live 900s would die at ~5 minutes. The heartbeat
      // plus the client's re-mint loop would hide that as an unexplained
      // five-minute reconnect cycle rather than an error.
      server.requestTimeout = 0;
      server.headersTimeout = 60_000;

      // Open SSE streams hold a response object, two timers and a slot in the
      // hub's fan-out maps each. Without this, `docker compose stop` waits out
      // the grace period and every client sees a TCP reset instead of a clean
      // close-then-remint.
      const shutdown = (signal: string): void => {
        logger.info({ operation: "shutdown", signal }, "Shutting down");
        const hub = container.isBound("RealtimeHub") ? container.get<IRealtimeHub>("RealtimeHub") : null;
        // The export part first: it hands a part in progress back (nak) before NATS closes.
        const stopExport = async (): Promise<void> => {
          await crmExport?.stop();
          await exportNats?.close();
        };
        void Promise.allSettled([hub?.dispose(), stopExport()]).finally(() => server.close(() => process.exit(0)));
      };
      process.once("SIGTERM", () => shutdown("SIGTERM"));
      process.once("SIGINT", () => shutdown("SIGINT"));
    }
  } catch (error) {
    logger.error({ operation: "startServer", err: error }, "Failed to initialize app");
    process.exit(1);
  }
};

// Execute the start function
await startServer();
export { i18next };
/**
 * Express application instance configured with middleware and routes
 * @module app
 * @exports Express application
 */
export default app;
