import Link from "next/link";
import { notFound } from "next/navigation";

import {
  AccountRowActions,
  CreateAccountForm,
  ErrorStatusForm,
  PermissionToggle,
  SettingForm,
} from "@/components/internal/ManageForms";
import {
  buttonClass,
  Counts,
  Denied,
  fieldClass,
  InternalShell,
  linkClass,
  Pager,
  when,
} from "@/components/internal/InternalShell";
import { APPOINTMENT_STATUSES } from "@/lib/appointments/constants";
import { listInternalAccounts } from "@/lib/internal/accounts";
import {
  getAdminActivity,
  getErrorFor,
  getMessageStatus,
  getOperationalReport,
  getSecurityLog,
  getSystemDashboard,
  getSystemHealth,
  listAppointmentsForAdmin,
  listErrorsFor,
  listFrontDeskAppointments,
} from "@/lib/internal/monitoring";
import { PORTALS, type PortalId } from "@/lib/internal/portals";
import { getRoleMatrix } from "@/lib/internal/roles";
import { requireInternalSession } from "@/lib/internal/session";
import { listSettings } from "@/lib/internal/settings";
import {
  RESOLUTION_STATUSES,
  SEVERITIES,
} from "@/lib/observability/error-store";

export type Params = Record<string, string | string[] | undefined>;
const one = (value: string | string[] | undefined) =>
  Array.isArray(value) ? value[0] : value;
const pageNumber = (params: Params) =>
  Number.parseInt(one(params.page) ?? "1", 10);
const environment = () =>
  process.env.APP_ENVIRONMENT ?? process.env.NODE_ENV ?? "unknown";
const here = (portal: PortalId, path = "") => `${PORTALS[portal].base}${path}`;

export async function DashboardBody({ portal }: { portal: PortalId }) {
  const s = await requireInternalSession(portal, "VIEW_SYSTEM_HEALTH");
  const data = await getSystemDashboard(s.ctx, s.principal);
  const accounts: Record<string, number> = {};
  if (data.ok)
    for (const row of data.accounts)
      accounts[`${row.role} ${row.status.toLowerCase()}`] = row.count;
  return (
    <InternalShell
      portal={portal}
      current={here(portal)}
      title={
        portal === "super-admin" ? "System dashboard" : "Operations dashboard"
      }
      intro="Counts only. No patient information appears on this page."
    >
      {!data.ok ? (
        <Denied message={data.message} />
      ) : (
        <div className="space-y-8">
          <Counts title="Open errors by severity" values={data.openErrors} />
          <Counts title="Message deliveries" values={data.deliveries} />
          <Counts
            title="Activity"
            values={{
              "Errors in the last 24 h": data.errorsLast24h,
              "Active sessions": data.activeSessions,
            }}
          />
          {portal === "super-admin" ? (
            <Counts title="Accounts" values={accounts} />
          ) : null}
        </div>
      )}
    </InternalShell>
  );
}

export async function HealthBody({ portal }: { portal: PortalId }) {
  const s = await requireInternalSession(portal, "VIEW_SYSTEM_HEALTH");
  const health = await getSystemHealth(s.ctx, s.principal, environment());
  return (
    <InternalShell
      portal={portal}
      current={here(portal, "/health")}
      title="System health"
      intro="A live check made when this page loads. It shows status only; no secret or connection detail."
    >
      {!health.ok ? (
        <Denied message={health.message} />
      ) : (
        <dl className="grid gap-3 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-text-muted">Environment</dt>
            <dd>{health.environment}</dd>
          </div>
          <div>
            <dt className="text-text-muted">Database</dt>
            <dd data-testid="health-database">
              {health.database === "ok" ? "Reachable" : "Unreachable"} (
              {health.latencyMs} ms)
            </dd>
          </div>
          <div>
            <dt className="text-text-muted">Errors in the last hour</dt>
            <dd>{health.errorsLastHour}</dd>
          </div>
          <div>
            <dt className="text-text-muted">Open critical errors</dt>
            <dd>{health.openCritical}</dd>
          </div>
          <div>
            <dt className="text-text-muted">Failed message deliveries</dt>
            <dd>{health.failedDeliveries}</dd>
          </div>
          <div>
            <dt className="text-text-muted">Checked</dt>
            <dd>{when(health.checkedAt)}</dd>
          </div>
        </dl>
      )}
    </InternalShell>
  );
}

export async function ErrorsListBody({
  portal,
  params,
}: {
  portal: PortalId;
  params: Params;
}) {
  const s = await requireInternalSession(portal, "VIEW_ERRORS");
  const result = await listErrorsFor(s.ctx, s.principal, {
    severity: one(params.severity),
    status: one(params.status),
    component: one(params.component),
    category: one(params.category),
    from: one(params.from),
    to: one(params.to),
    q: one(params.q),
    page: pageNumber(params),
  });
  const base = here(portal, "/errors");
  const f = result.ok ? result.filters : null;
  const extra = result.ok
    ? Object.entries(result.filters)
        .filter(([k, v]) => k !== "page" && v)
        .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
        .join("&")
    : "";
  return (
    <InternalShell
      portal={portal}
      current={base}
      title="Errors"
      intro={
        portal === "admin"
          ? "Sanitised operational errors. Stack traces and raw technical metadata are available to Super Administrators only."
          : "Sanitised technical errors recorded by the website, including stack frames and context."
      }
    >
      <form
        method="get"
        action={base}
        role="search"
        aria-label="Filter errors"
        className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
      >
        <div className="lg:col-span-2">
          <label htmlFor="q" className="text-sm font-medium">
            Reference, code or text
          </label>
          <input
            id="q"
            name="q"
            type="search"
            maxLength={80}
            defaultValue={f?.q ?? ""}
            className={fieldClass}
          />
        </div>
        <div>
          <label htmlFor="severity" className="text-sm font-medium">
            Severity
          </label>
          <select
            id="severity"
            name="severity"
            defaultValue={f?.severity ?? ""}
            className={fieldClass}
          >
            <option value="">All</option>
            {SEVERITIES.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="status" className="text-sm font-medium">
            Status
          </label>
          <select
            id="status"
            name="status"
            defaultValue={f?.status ?? ""}
            className={fieldClass}
          >
            <option value="">All</option>
            {RESOLUTION_STATUSES.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
        </div>
        <div className="flex gap-2 sm:col-span-2 lg:col-span-4">
          <button type="submit" className={buttonClass}>
            Filter
          </button>
          <Link href={base} className={linkClass}>
            Clear
          </Link>
        </div>
      </form>
      {!result.ok ? (
        <Denied message={result.message} />
      ) : result.total === 0 ? (
        <p role="status" className="mt-8 text-sm">
          No errors match.
        </p>
      ) : (
        <>
          <p role="status" className="text-text-muted mt-6 text-sm">
            {result.total} error{result.total === 1 ? "" : "s"} · page{" "}
            {result.page} of {result.pageCount}
          </p>
          <ul className="mt-2 divide-y">
            {result.rows.map((row) => (
              <li key={row.id} className="py-3 text-sm">
                <Link
                  href={`${base}/${row.id}`}
                  className="block underline-offset-4 hover:underline"
                >
                  <span className="flex flex-wrap items-baseline justify-between gap-x-4">
                    <span>
                      <span className="font-medium">{row.severity}</span> ·{" "}
                      {row.component} · {row.code}
                    </span>
                    <span className="text-text-muted">
                      {row.resolutionStatus} · {row.occurrenceCount}× · last{" "}
                      {when(row.lastSeenAt)}
                    </span>
                  </span>
                  <span className="text-text-muted mt-1 block">
                    {row.message}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          <Pager
            base={base}
            page={result.page}
            hasNext={result.page < result.pageCount}
            extra={extra}
          />
        </>
      )}
    </InternalShell>
  );
}

export async function ErrorDetailBody({
  portal,
  id,
}: {
  portal: PortalId;
  id: string;
}) {
  const s = await requireInternalSession(portal, "VIEW_ERRORS");
  const result = await getErrorFor(s.ctx, s.principal, id);
  if (!result.ok) {
    if (result.message.includes("not found")) notFound();
    return (
      <InternalShell
        portal={portal}
        current={here(portal, "/errors")}
        title="Error"
      >
        <Denied message={result.message} />
      </InternalShell>
    );
  }
  const e = result.row;
  const canResolve = s.principal.permissions.includes("RESOLVE_ERRORS");
  const detail = (label: string, value: string | number | null | undefined) => (
    <div>
      <dt className="text-text-muted">{label}</dt>
      <dd className="break-words">{value ?? "—"}</dd>
    </div>
  );
  return (
    <InternalShell
      portal={portal}
      current={here(portal, "/errors")}
      title={e.code}
    >
      <p>
        <Link href={here(portal, "/errors")} className="text-sm underline">
          ← All errors
        </Link>
      </p>
      <p className="text-text-muted mt-3 text-sm">
        {e.severity} · {e.component} · {e.category}
      </p>
      <p className="mt-3 text-sm">{e.message}</p>
      <dl className="mt-6 grid gap-3 text-sm sm:grid-cols-2">
        {detail("Reference (latest correlation ID)", e.correlationId)}
        {detail("Occurrences", e.occurrenceCount)}
        {detail("Environment", e.environment)}
        {detail("First seen", when(e.firstSeenAt))}
        {detail("Last seen", when(e.lastSeenAt))}
        {detail("Route", e.route)}
        {detail(
          "HTTP",
          [e.httpMethod, e.httpStatus].filter(Boolean).join(" ") || null,
        )}
        {detail("Status", e.resolutionStatus)}
        {e.exceptionType ? detail("Exception type", e.exceptionType) : null}
      </dl>
      {e.sanitizedMetadata ? (
        <>
          <h2 className="mt-8 text-lg">Context</h2>
          <pre className="bg-surface mt-2 overflow-x-auto rounded p-3 text-xs">
            {JSON.stringify(e.sanitizedMetadata, null, 2)}
          </pre>
        </>
      ) : null}
      {e.sanitizedStackTrace ? (
        <>
          <h2 className="mt-8 text-lg">Stack frames</h2>
          <pre className="bg-surface mt-2 overflow-x-auto rounded p-3 text-xs">
            {e.sanitizedStackTrace}
          </pre>
        </>
      ) : null}
      {!e.sanitizedStackTrace && portal === "admin" ? (
        <p className="text-text-muted mt-8 text-sm">
          Technical details are restricted to Super Administrators.
        </p>
      ) : null}
      {canResolve ? (
        <>
          <h2 className="mt-8 text-lg">Resolution</h2>
          <div className="mt-3">
            <ErrorStatusForm
              portal={portal}
              id={e.id}
              status={e.resolutionStatus}
              note={e.resolutionNote}
            />
          </div>
        </>
      ) : null}
    </InternalShell>
  );
}

export async function AccountsBody({ portal }: { portal: PortalId }) {
  const s = await requireInternalSession(portal, "MANAGE_STAFF_ACCOUNTS");
  const rows = await listInternalAccounts(s.ctx, s.principal);
  const canAdmin = s.principal.permissions.includes("MANAGE_ADMIN_ACCOUNTS");
  const roles: ("ADMIN" | "STAFF")[] = canAdmin
    ? ["ADMIN", "STAFF"]
    : ["STAFF"];
  return (
    <InternalShell
      portal={portal}
      current={here(portal, "/accounts")}
      title={canAdmin ? "Administrator and staff accounts" : "Staff accounts"}
      intro="New accounts get a one-time temporary password and must change it and set up 2-step verification at first sign-in. Super Administrator accounts are never created here."
    >
      <h2 className="text-lg">Create an account</h2>
      <div className="mt-3">
        <CreateAccountForm portal={portal} roles={roles} />
      </div>
      <h2 className="mt-10 text-lg">Accounts</h2>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead>
            <tr>
              <th className="py-2 pr-4">Email</th>
              <th className="pr-4">Role</th>
              <th className="pr-4">Status</th>
              <th className="pr-4">Last sign-in</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr
                key={row.id}
                className="border-brand-muted/30 border-t align-top"
              >
                <td className="py-2 pr-4 break-all">{row.email}</td>
                <td className="pr-4">{row.role}</td>
                <td className="pr-4">
                  {row.status}
                  {row.mustChangePassword ? " (password change pending)" : ""}
                </td>
                <td className="pr-4">{when(row.lastLoginAt)}</td>
                <td>
                  {row.role === "SUPER_ADMIN" ||
                  s.principal.userId === row.id ? (
                    <span className="text-text-muted">—</span>
                  ) : (
                    <AccountRowActions
                      portal={portal}
                      userId={row.id}
                      status={row.status}
                      email={row.email}
                    />
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </InternalShell>
  );
}

export async function RolesBody({ portal }: { portal: PortalId }) {
  const s = await requireInternalSession(portal, "MANAGE_ROLES");
  const matrix = await getRoleMatrix(s.ctx, s.principal);
  return (
    <InternalShell
      portal={portal}
      current={here(portal, "/roles")}
      title="Roles and permissions"
      intro="Only the permissions marked editable can be changed, and only for ADMIN and STAFF. Clinical, security-log and account-management permissions can never be handed to those roles here. Every change is recorded."
    >
      {!matrix.ok ? (
        <Denied message={matrix.message} />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr>
                <th className="py-2 pr-4">Permission</th>
                {matrix.roles.map((r) => (
                  <th key={r} className="pr-3">
                    {r}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {matrix.rows.map((row) => (
                <tr key={row.name} className="border-brand-muted/30 border-t">
                  <td className="py-2 pr-4">
                    <span className="font-mono text-xs">{row.name}</span>
                    <span className="text-text-muted block text-xs">
                      {row.description}
                    </span>
                  </td>
                  {matrix.roles.map((role) => (
                    <td key={role} className="pr-3">
                      {(row.editableFor as string[]).includes(role) ? (
                        <PermissionToggle
                          portal={portal}
                          role={role}
                          permission={row.name}
                          granted={row.grants[role]}
                        />
                      ) : row.grants[role] ? (
                        <span aria-label="granted">✓</span>
                      ) : (
                        <span
                          aria-label="not granted"
                          className="text-text-muted"
                        >
                          –
                        </span>
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </InternalShell>
  );
}

export async function SettingsBody({ portal }: { portal: PortalId }) {
  const s = await requireInternalSession(portal, "MANAGE_SYSTEM_SETTINGS");
  const result = await listSettings(s.ctx, s.principal);
  return (
    <InternalShell
      portal={portal}
      current={here(portal, "/settings")}
      title="System configuration"
      intro="Operational settings only. Secrets, keys and connection details are never stored or shown here. An environment variable, when set, takes precedence over a saved value in the purge job."
    >
      {!result.ok ? (
        <Denied message={result.message} />
      ) : (
        <div className="space-y-6">
          {result.settings.map((item) => (
            <SettingForm
              key={item.key}
              portal={portal}
              settingKey={item.key}
              label={item.label}
              value={item.value}
              min={item.min}
              max={item.max}
            />
          ))}
        </div>
      )}
    </InternalShell>
  );
}

function LogTable({
  rows,
}: {
  rows: {
    id: string;
    what: string;
    result: string | null;
    target: string | null;
    at: Date;
    actor: string | null;
    role?: string;
  }[];
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead>
          <tr>
            <th className="py-2 pr-4">When</th>
            <th className="pr-4">Actor</th>
            <th className="pr-4">Event</th>
            <th className="pr-4">Target</th>
            <th>Result</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="border-brand-muted/30 border-t">
              <td className="py-2 pr-4 whitespace-nowrap">{when(r.at)}</td>
              <td className="pr-4">
                {r.actor ?? "system"}
                {r.role ? ` (${r.role})` : ""}
              </td>
              <td className="pr-4 font-mono text-xs">{r.what}</td>
              <td className="pr-4">{r.target ?? "—"}</td>
              <td>{r.result ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export async function SecurityBody({
  portal,
  params,
}: {
  portal: PortalId;
  params: Params;
}) {
  const s = await requireInternalSession(portal, "VIEW_SECURITY_LOGS");
  const kind = one(params.kind) === "security" ? "security" : "audit";
  const result = await getSecurityLog(s.ctx, s.principal, {
    page: pageNumber(params),
    kind,
  });
  const base = here(portal, "/security");
  return (
    <InternalShell
      portal={portal}
      current={base}
      title="Security audit logs"
      intro="Audit entries and sign-in security events. Addresses are stored only as one-way hashes and are not shown."
    >
      <p className="mb-4 flex gap-3 text-sm">
        <Link
          href={base}
          aria-current={kind === "audit" ? "page" : undefined}
          className={kind === "audit" ? "font-medium underline" : "underline"}
        >
          Audit log
        </Link>
        <Link
          href={`${base}?kind=security`}
          aria-current={kind === "security" ? "page" : undefined}
          className={
            kind === "security" ? "font-medium underline" : "underline"
          }
        >
          Security events
        </Link>
      </p>
      {!result.ok ? (
        <Denied message={result.message} />
      ) : (
        <>
          <LogTable rows={result.rows} />
          <Pager
            base={base}
            page={result.page}
            hasNext={result.hasNext}
            extra={kind === "security" ? "kind=security" : undefined}
          />
        </>
      )}
    </InternalShell>
  );
}

export async function ActivityBody({
  portal,
  params,
}: {
  portal: PortalId;
  params: Params;
}) {
  const s = await requireInternalSession(portal, "VIEW_ADMIN_ACTIVITY");
  const result = await getAdminActivity(s.ctx, s.principal, {
    page: pageNumber(params),
  });
  const base = here(portal, "/activity");
  return (
    <InternalShell
      portal={portal}
      current={base}
      title="Administrative activity"
      intro="Actions performed by Super Administrator, Administrator and Staff accounts."
    >
      {!result.ok ? (
        <Denied message={result.message} />
      ) : (
        <>
          <LogTable
            rows={result.rows.map((r) => ({
              id: r.id,
              what: r.action,
              result: r.result,
              target: r.targetType,
              at: r.at,
              actor: r.actor,
              role: r.role,
            }))}
          />
          <Pager base={base} page={result.page} hasNext={result.hasNext} />
        </>
      )}
    </InternalShell>
  );
}

export async function AppointmentsBody({
  portal,
  params,
}: {
  portal: PortalId;
  params: Params;
}) {
  const s = await requireInternalSession(portal, "VIEW_ALL_APPOINTMENTS");
  const status = one(params.status);
  const result = await listAppointmentsForAdmin(s.ctx, s.principal, {
    status,
    page: pageNumber(params),
  });
  const base = here(portal, "/appointments");
  return (
    <InternalShell
      portal={portal}
      current={base}
      title="Appointments"
      intro="Operational overview: identifiers, time, type and status. Patient names, contact details and reasons are not shown to administrators."
    >
      <form
        method="get"
        action={base}
        className="flex flex-wrap items-end gap-3"
      >
        <div>
          <label htmlFor="status" className="text-sm font-medium">
            Status
          </label>
          <select
            id="status"
            name="status"
            defaultValue={status ?? ""}
            className={fieldClass}
          >
            <option value="">All</option>
            {[...APPOINTMENT_STATUSES].map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
        </div>
        <button type="submit" className={buttonClass}>
          Filter
        </button>
      </form>
      {!result.ok ? (
        <Denied message={result.message} />
      ) : (
        <>
          <table className="mt-6 w-full text-left text-sm">
            <thead>
              <tr>
                <th className="py-2 pr-4">Reference</th>
                <th className="pr-4">When</th>
                <th className="pr-4">Type</th>
                <th className="pr-4">Status</th>
                <th>Patient ID</th>
              </tr>
            </thead>
            <tbody>
              {result.rows.map((r) => (
                <tr key={r.publicId} className="border-brand-muted/30 border-t">
                  <td className="py-2 pr-4">{r.publicId}</td>
                  <td className="pr-4">{when(r.startsAt)}</td>
                  <td className="pr-4">{r.type}</td>
                  <td className="pr-4">{r.status}</td>
                  <td>{r.patientPublicId}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <Pager
            base={base}
            page={result.page}
            hasNext={result.hasNext}
            extra={status ? `status=${encodeURIComponent(status)}` : undefined}
          />
        </>
      )}
    </InternalShell>
  );
}

export async function ReportsBody({ portal }: { portal: PortalId }) {
  const s = await requireInternalSession(portal, "VIEW_REPORTS");
  const report = await getOperationalReport(s.ctx, s.principal, 30);
  return (
    <InternalShell
      portal={portal}
      current={here(portal, "/reports")}
      title="Operational reports"
      intro="The last 30 days, as counts. No personal information."
    >
      {!report.ok ? (
        <Denied message={report.message} />
      ) : (
        <div className="space-y-8">
          <Counts
            title="Appointments created, by status"
            values={report.appointmentsByStatus}
          />
          <Counts
            title="Message deliveries, by status"
            values={report.deliveriesByStatus}
          />
          <Counts
            title="Errors, by severity"
            values={report.errorsBySeverity}
          />
        </div>
      )}
    </InternalShell>
  );
}

export async function MessagesBody({ portal }: { portal: PortalId }) {
  const s = await requireInternalSession(portal, "VIEW_MESSAGE_STATUS");
  const result = await getMessageStatus(s.ctx, s.principal);
  return (
    <InternalShell
      portal={portal}
      current={here(portal, "/messages")}
      title="Message delivery"
      intro="The last 7 days, grouped by message type and outcome. Message content and recipient addresses are not shown."
    >
      {!result.ok ? (
        <Denied message={result.message} />
      ) : result.rows.length === 0 ? (
        <p role="status" className="text-sm">
          No messages in this period.
        </p>
      ) : (
        <table className="w-full text-left text-sm">
          <thead>
            <tr>
              <th className="py-2 pr-4">Message</th>
              <th className="pr-4">Status</th>
              <th className="pr-4">Reason</th>
              <th>Count</th>
            </tr>
          </thead>
          <tbody>
            {result.rows.map((r, i) => (
              <tr key={i} className="border-brand-muted/30 border-t">
                <td className="py-2 pr-4">{r.event}</td>
                <td className="pr-4">{r.status}</td>
                <td className="pr-4">{r.errorCode ?? "—"}</td>
                <td>{r.count}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </InternalShell>
  );
}

export async function FrontDeskBody({ portal }: { portal: PortalId }) {
  const s = await requireInternalSession(portal, "VIEW_FRONTDESK_APPOINTMENTS");
  const result = await listFrontDeskAppointments(s.ctx, s.principal);
  return (
    <InternalShell
      portal={portal}
      current={here(portal)}
      title="Today and upcoming"
      intro="Active appointments for the next seven days, for the front desk. Names only: no contact details, notes or reasons."
    >
      {!result.ok ? (
        <Denied message={result.message} />
      ) : result.rows.length === 0 ? (
        <p role="status" className="text-sm">
          No upcoming appointments.
        </p>
      ) : (
        <table className="w-full text-left text-sm">
          <thead>
            <tr>
              <th className="py-2 pr-4">When</th>
              <th className="pr-4">Patient</th>
              <th className="pr-4">Type</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {result.rows.map((r) => (
              <tr key={r.publicId} className="border-brand-muted/30 border-t">
                <td className="py-2 pr-4 whitespace-nowrap">
                  {when(r.startsAt)}
                </td>
                <td className="pr-4">{r.patientName}</td>
                <td className="pr-4">{r.type}</td>
                <td>{r.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </InternalShell>
  );
}
