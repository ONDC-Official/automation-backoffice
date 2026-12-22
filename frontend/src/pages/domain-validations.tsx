import React, { useCallback, useEffect, useMemo, useState } from "react";
import axios from "axios";
import { Link } from "react-router-dom";
import { toast } from "react-toastify";
import { getStoredUser, isAdmin } from "../utils/auth";
import { backendUrl } from "../config/env";

interface DomainSummary {
  domain: string;
  version: string;
  branch?: string;
  builtAt?: string;
  l1: number | null;
  l2: number | null;
  apis: { api: string; l1: number; l2: number }[];
  warnings: string[];
  countedAt?: string;
  lastError?: string;
}

interface LatestRun {
  trigger: "schedule" | "manual";
  requestedBy?: string;
  status: "running" | "succeeded" | "partial" | "failed";
  startedAt: string;
  finishedAt?: string;
  total: number;
  checked: number;
  updated: number;
  failed: number;
  error?: string;
}

interface SummaryResponse {
  summaries: DomainSummary[];
  latestRun: LatestRun | null;
  lastCompletedAt?: string;
  stale: boolean;
  refreshWaitSeconds: number;
}

type SortKey = "domain" | "version" | "l1" | "l2" | "total" | "builtAt";

const POLL_INTERVAL_MS = 3000;

const WARNING_TEXT: Record<string, string> = {
  NO_VALIDATION_TABLE: "This build has no L1 validation table.",
  VALIDATION_TABLE_OUTDATED:
    "The L1 table is older than the build, so the L1 count may be out of date.",
  NO_FLOWS: "This build has no playground flows, so it has no L2 checks.",
  L2_INCOMPLETE:
    "Some playground code could not be read, so the L2 count may be low.",
};

const COLUMNS: { key: SortKey; label: string; numeric?: boolean }[] = [
  { key: "domain", label: "Domain" },
  { key: "version", label: "Version" },
  { key: "l1", label: "L1", numeric: true },
  { key: "l2", label: "L2", numeric: true },
  { key: "total", label: "Total", numeric: true },
  { key: "builtAt", label: "Last built" },
];

const formatTime = (value?: string) =>
  value
    ? new Date(value).toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      })
    : "—";

const formatCount = (value: number | null) =>
  value === null ? "—" : value.toLocaleString();

const totalOf = ({ l1, l2 }: DomainSummary) =>
  l1 === null && l2 === null ? null : (l1 ?? 0) + (l2 ?? 0);

const sortValue = (row: DomainSummary, key: SortKey) =>
  key === "total" ? totalOf(row) : row[key];

const compareRows = (a: DomainSummary, b: DomainSummary, key: SortKey) => {
  const left = sortValue(a, key) ?? "";
  const right = sortValue(b, key) ?? "";
  if (typeof left === "number" && typeof right === "number") {
    return left - right;
  }
  return String(left).localeCompare(String(right), undefined, { numeric: true });
};

const describeRun = (run: LatestRun) => {
  const starter =
    run.trigger === "manual" ? `@${run.requestedBy || "unknown"}` : "schedule";
  if (run.status === "running") {
    return run.total > 0
      ? `Refreshing: ${run.checked} of ${run.total} checked`
      : "Refreshing…";
  }
  if (run.status === "failed") {
    return `Last refresh failed (${starter}): ${run.error || "unknown error"}`;
  }
  const failures = run.failed > 0 ? `, ${run.failed} failed` : "";
  return `Last refresh (${starter}): ${run.updated} updated${failures}`;
};

const StatusBadge: React.FC<{ row: DomainSummary }> = ({ row }) => {
  const [label, style] = row.lastError
    ? ["Failed", "bg-red-100 text-red-800"]
    : row.warnings.length > 0
      ? ["Check", "bg-yellow-100 text-yellow-800"]
      : ["OK", "bg-green-100 text-green-800"];
  return (
    <span className={`px-2 py-0.5 rounded-full text-xs ${style}`}>{label}</span>
  );
};

const RowDetails: React.FC<{ row: DomainSummary }> = ({ row }) => (
  <div className="space-y-3">
    {row.lastError && (
      <p className="text-red-700">
        The latest refresh failed: {row.lastError}.
        {row.countedAt && " These are the last good numbers."}
      </p>
    )}
    {row.warnings.map((warning) => (
      <p key={warning} className="text-yellow-800">
        {WARNING_TEXT[warning] || warning}
      </p>
    ))}
    {row.apis.length > 0 && (
      <table className="text-sm">
        <thead className="text-gray-500 text-left">
          <tr>
            <th className="pr-8 py-1 font-medium">API</th>
            <th className="pr-8 py-1 font-medium text-right">L1</th>
            <th className="py-1 font-medium text-right">L2</th>
          </tr>
        </thead>
        <tbody>
          {row.apis.map(({ api, l1, l2 }) => (
            <tr key={api}>
              <td className="pr-8 py-1 text-gray-700">{api}</td>
              <td className="pr-8 py-1 text-right tabular-nums">
                {row.l1 === null ? "—" : l1.toLocaleString()}
              </td>
              <td className="py-1 text-right tabular-nums">
                {l2.toLocaleString()}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    )}
    <p className="text-xs text-gray-500">Counted {formatTime(row.countedAt)}</p>
  </div>
);

const DomainValidationsPage: React.FC = () => {
  const [data, setData] = useState<SummaryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [starting, setStarting] = useState(false);
  const [search, setSearch] = useState("");
  const [domain, setDomain] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; ascending: boolean }>({
    key: "domain",
    ascending: true,
  });
  const [openRow, setOpenRow] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await axios.get<SummaryResponse>(
        `${backendUrl}/validation-summary`,
        { headers: { Authorization: `Bearer ${getStoredUser()?.token}` } }
      );
      setData(response.data);
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // The saved numbers stay on screen while a refresh is running.
  const running = data?.latestRun?.status === "running";
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(load, POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [running, load]);

  const handleRefresh = async () => {
    setStarting(true);
    try {
      const response = await axios.post(
        `${backendUrl}/validation-summary/refresh`,
        {},
        { headers: { Authorization: `Bearer ${getStoredUser()?.token}` } }
      );
      toast.info(
        response.data.status === "busy"
          ? "A refresh is already running"
          : "Refresh started"
      );
      await load();
    } catch (e: any) {
      const seconds = e?.response?.data?.retryAfterSeconds;
      toast.error(
        seconds
          ? `Refreshed recently. Try again in ${Math.ceil(seconds / 60)} min`
          : e?.response?.data?.message || "Failed to start the refresh"
      );
    } finally {
      setStarting(false);
    }
  };

  const summaries = useMemo(() => data?.summaries ?? [], [data]);
  const domains = useMemo(
    () => [...new Set(summaries.map((row) => row.domain))],
    [summaries]
  );
  const rows = useMemo(() => {
    const text = search.trim().toLowerCase();
    const direction = sort.ascending ? 1 : -1;
    return summaries
      .filter(
        (row) =>
          (!domain || row.domain === domain) &&
          `${row.domain} ${row.version} ${row.branch ?? ""}`
            .toLowerCase()
            .includes(text)
      )
      .sort(
        (a, b) =>
          direction * compareRows(a, b, sort.key) ||
          compareRows(a, b, "domain") ||
          compareRows(a, b, "version")
      );
  }, [summaries, search, domain, sort]);

  const handleSort = (key: SortKey) =>
    setSort((current) => ({
      key,
      ascending: current.key === key ? !current.ascending : true,
    }));

  const sum = (pick: (row: DomainSummary) => number | null) =>
    rows.reduce((total, row) => total + (pick(row) ?? 0), 0);

  return (
    <div className="min-h-screen bg-gray-50 p-6">
      <div className="max-w-6xl mx-auto">
        <div className="flex items-center justify-between mb-6">
          <h1 className="text-2xl font-semibold text-gray-800">
            Domain Validations
          </h1>
          <Link to="/dashboard" className="text-sm text-blue-600 hover:underline">
            ← Back to dashboard
          </Link>
        </div>

        {data?.stale && (
          <div className="bg-yellow-50 border border-yellow-300 text-yellow-900 text-sm rounded-md p-3 mb-4">
            These numbers are more than 24 hours old.
          </div>
        )}
        {loadFailed && data && (
          <div className="bg-red-50 border border-red-300 text-red-800 text-sm rounded-md p-3 mb-4">
            The latest state could not be loaded. The numbers below may be out of
            date.
          </div>
        )}

        <div className="bg-white rounded-lg shadow p-4 mb-6 flex flex-wrap items-end gap-3">
          <div className="flex flex-col">
            <label htmlFor="search" className="text-xs text-gray-500 mb-1">
              Search
            </label>
            <input
              id="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Domain, version or branch"
              className="px-3 py-2 border border-gray-300 rounded-md text-sm w-56 focus:ring-blue-500 focus:border-blue-500"
            />
          </div>
          <div className="flex flex-col">
            <label htmlFor="domain" className="text-xs text-gray-500 mb-1">
              Domain
            </label>
            <select
              id="domain"
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
              className="px-3 py-2 border border-gray-300 rounded-md text-sm focus:ring-blue-500 focus:border-blue-500"
            >
              <option value="">All domains</option>
              {domains.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </div>
          <div className="ml-auto flex items-center gap-4">
            <div className="text-right text-sm" aria-live="polite">
              <div className="text-gray-700">
                Last updated {formatTime(data?.lastCompletedAt)}
              </div>
              {data?.latestRun && (
                <div
                  className={
                    data.latestRun.status === "failed"
                      ? "text-red-700"
                      : "text-gray-500"
                  }
                >
                  {describeRun(data.latestRun)}
                </div>
              )}
            </div>
            {isAdmin() && (
              <button
                onClick={handleRefresh}
                disabled={starting || running}
                className="px-4 py-2 rounded-md bg-gray-900 text-white text-sm hover:bg-black disabled:opacity-50"
              >
                {running ? "Refreshing…" : "Refresh"}
              </button>
            )}
          </div>
        </div>

        <div className="bg-white rounded-lg shadow overflow-x-auto">
          {loading ? (
            <div className="p-8 text-center text-gray-500">Loading…</div>
          ) : !data ? (
            <div className="p-8 text-center text-gray-500">
              <p className="mb-3">The validation counts could not be loaded.</p>
              <button
                onClick={load}
                className="px-3 py-1 rounded-md bg-gray-100 text-gray-700 text-sm hover:bg-gray-200"
              >
                Try again
              </button>
            </div>
          ) : rows.length === 0 ? (
            <div className="p-8 text-center text-gray-500">
              {summaries.length > 0
                ? "No domains match your search."
                : running
                  ? "Counting validations for the first time…"
                  : isAdmin()
                    ? "No counts yet. Press Refresh to create them."
                    : "No counts yet. An admin can create them with Refresh."}
            </div>
          ) : (
            <table className="w-full text-sm">
              <thead className="bg-gray-50 text-gray-500 text-left">
                <tr>
                  {COLUMNS.map(({ key, label, numeric }) => (
                    <th
                      key={key}
                      aria-sort={
                        sort.key !== key
                          ? "none"
                          : sort.ascending
                            ? "ascending"
                            : "descending"
                      }
                      className={`px-4 py-3 ${numeric ? "text-right" : ""}`}
                    >
                      <button
                        onClick={() => handleSort(key)}
                        className="font-semibold hover:text-gray-800"
                      >
                        {label}
                        {sort.key === key && (sort.ascending ? " ↑" : " ↓")}
                      </button>
                    </th>
                  ))}
                  <th className="px-4 py-3">Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const id = `${row.domain} ${row.version}`;
                  const open = openRow === id;
                  return (
                    <React.Fragment key={id}>
                      <tr className="border-t border-gray-100">
                        <td className="px-4 py-3">
                          <button
                            onClick={() => setOpenRow(open ? null : id)}
                            aria-expanded={open}
                            className="text-left"
                          >
                            <span className="font-medium text-gray-800 whitespace-nowrap">
                              {open ? "▾" : "▸"} {row.domain}
                            </span>
                            <span className="block text-gray-500 pl-4">
                              {row.branch || "—"}
                            </span>
                          </button>
                        </td>
                        <td className="px-4 py-3 text-gray-600">{row.version}</td>
                        <td className="px-4 py-3 text-right tabular-nums">
                          {formatCount(row.l1)}
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums">
                          {formatCount(row.l2)}
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums font-medium">
                          {formatCount(totalOf(row))}
                        </td>
                        <td className="px-4 py-3 text-gray-600 whitespace-nowrap">
                          {formatTime(row.builtAt)}
                        </td>
                        <td className="px-4 py-3">
                          <StatusBadge row={row} />
                        </td>
                      </tr>
                      {open && (
                        <tr className="bg-gray-50">
                          <td colSpan={COLUMNS.length + 1} className="px-8 py-4">
                            <RowDetails row={row} />
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
              <tfoot className="border-t border-gray-200 bg-gray-50 font-medium text-gray-800">
                <tr>
                  <td className="px-4 py-3" colSpan={2}>
                    {rows.length} {rows.length === 1 ? "version" : "versions"}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums">
                    {sum((row) => row.l1).toLocaleString()}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums">
                    {sum((row) => row.l2).toLocaleString()}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums">
                    {sum(totalOf).toLocaleString()}
                  </td>
                  <td colSpan={2} />
                </tr>
              </tfoot>
            </table>
          )}
        </div>
        <p className="text-xs text-gray-500 mt-3">
          L1 counts every rule in the published spec. L2 counts each different
          failure in the playground checks once per API.
        </p>
      </div>
    </div>
  );
};

export default DomainValidationsPage;
