import { index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

import { users } from "@/lib/identity/schema";

/** Operational error log (migration 0013). Safe, sanitised content only. */
export const errorEvents = pgTable(
  "error_events",
  {
    id: uuid("id").primaryKey(),
    errorUuid: uuid("error_uuid").notNull(),
    correlationId: text("correlation_id").notNull(),
    fingerprint: text("fingerprint").notNull(),
    environment: text("environment").notNull(),
    component: text("component").notNull(),
    category: text("category").notNull(),
    code: text("code").notNull(),
    severity: text("severity").notNull(),
    message: text("message").notNull(),
    exceptionType: text("exception_type"),
    sanitizedStackTrace: text("sanitized_stack_trace"),
    route: text("route"),
    httpMethod: text("http_method"),
    httpStatus: integer("http_status"),
    sanitizedMetadata: jsonb("sanitized_metadata").$type<Record<string, string | number | boolean>>(),
    occurrenceCount: integer("occurrence_count").notNull().default(1),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolutionStatus: text("resolution_status").notNull().default("OPEN"),
    resolutionNote: text("resolution_note"),
    resolvedByUserId: uuid("resolved_by_user_id").references(() => users.id, { onDelete: "set null" }),
  },
  (table) => [
    uniqueIndex("error_events_fingerprint_uidx").on(table.fingerprint),
    uniqueIndex("error_events_error_uuid_uidx").on(table.errorUuid),
    index("error_events_correlation_idx").on(table.correlationId),
    index("error_events_severity_idx").on(table.severity, table.lastSeenAt),
    index("error_events_component_idx").on(table.component, table.lastSeenAt),
    index("error_events_category_idx").on(table.category, table.lastSeenAt),
    index("error_events_created_idx").on(table.createdAt),
    index("error_events_status_idx").on(table.resolutionStatus, table.lastSeenAt),
  ],
);
