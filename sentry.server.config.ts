import { SENTRY_DATA_COLLECTION } from "@/lib/sentry-data-collection";
import * as Sentry from "@sentry/nextjs";

const dsn = process.env.SENTRY_DSN;
if (dsn) {
  Sentry.init({
    dsn,
    environment: process.env.NODE_ENV,
    tracesSampleRate: 0.1,
    // Avoid leaking PII per CLAUDE.md — never send user input or full records.
    dataCollection: SENTRY_DATA_COLLECTION,
  });
}
