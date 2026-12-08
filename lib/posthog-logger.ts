import { SeverityNumber, type AnyValueMap, type Logger } from "@opentelemetry/api-logs";
import { BatchLogRecordProcessor, LoggerProvider } from "@opentelemetry/sdk-logs";
import { OTLPLogExporter } from "@opentelemetry/exporter-logs-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";

// Dedicated PostHog log exporter. Only lines emitted through logToPostHog() are exported;
// the app's existing console/other loggers are not attached to it.
let loggerProvider: LoggerProvider | null = null;
let logger: Logger | null = null;
let initialised = false;

function getLogger(): Logger | null {
  if (initialised) return logger;
  initialised = true;

  const token = process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN?.trim();
  const host = process.env.NEXT_PUBLIC_POSTHOG_HOST?.trim().replace(/\/+$/, "");
  if (!token || !host) {
    if (process.env.NODE_ENV !== "production") {
      const missing = !token ? "NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN" : "NEXT_PUBLIC_POSTHOG_HOST";
      console.warn(
        `${missing} variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once ${missing} is configured`
      );
    }
    return null;
  }

  loggerProvider = new LoggerProvider({
    resource: resourceFromAttributes({
      "service.name": "lesson-map",
      "deployment.environment": process.env.NODE_ENV ?? "development",
    }),
    processors: [
      new BatchLogRecordProcessor({
        exporter: new OTLPLogExporter({
          url: `${host}/i/v1/logs`,
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
        }),
      }),
    ],
  });
  // Taken from the provider we built, not the global logs API, which can stay a no-op.
  logger = loggerProvider.getLogger("lesson-map-posthog");
  return logger;
}

type LogLevel = "info" | "warn" | "error";

const SEVERITY: Record<LogLevel, SeverityNumber> = {
  info: SeverityNumber.INFO,
  warn: SeverityNumber.WARN,
  error: SeverityNumber.ERROR,
};

// Queues a log line and returns immediately; delivery happens in the background.
export function logToPostHog(level: LogLevel, body: string, attributes: AnyValueMap = {}): void {
  try {
    getLogger()?.emit({
      body,
      severityNumber: SEVERITY[level],
      severityText: level.toUpperCase(),
      attributes,
    });
  } catch {
    // Logging must never break the app's own work.
  }
}

// Call from after() or at shutdown, never before responding.
export async function flushPostHogLogs(): Promise<void> {
  try {
    await loggerProvider?.forceFlush();
  } catch {
    // Ignore delivery failures.
  }
}
