import { postgresConnection, postgresPool, workforceSessionUrl } from "./postgres-connection";
import { Client, Pool, type QueryArrayConfig } from "pg";

type ScopeCheck = { business_id: string | null; owner_id: string | null; safe_role: boolean };
type ReaderBackend = { pid: number; backend_start: string; xact_start: string };

async function stopReader(connectionString: string, backend: ReaderBackend) {
  const control = new Client({ ...postgresConnection(connectionString), connectionTimeoutMillis: 5_000, query_timeout: 7_000 });
  try {
    await control.connect();
    const { rows: [result] } = await control.query<{ stopped: boolean }>(`
      select coalesce((select pg_terminate_backend(pid, 5000) from pg_stat_activity
        where pid = $1 and backend_start::text = $2 and xact_start::text = $3), true) as stopped
    `, [backend.pid, backend.backend_start, backend.xact_start]);
    return result.stopped;
  } catch {
    return false;
  } finally {
    await control.end().catch(() => {});
  }
}

type ReaderPrincipal = { businessId: string; ownerId: string; employeeId?: string; grantDigest?: string };
type ReaderConnection = { pool: Pool; connectionString: string };

export class BusinessRecords {
  private readonly reader?: ReaderConnection;
  private readonly scopedReaders: Map<string, ReaderConnection>;

  // Explicit connections are retained for existing disposable tests. The
  // configured product uses the service-owned native credential resolver.
  constructor(connectionString?: string, scopedConnections: Readonly<Record<string, string>> = {},
    private readonly resolveReader?: (principal: ReaderPrincipal) => Promise<string>) {
    this.reader = connectionString ? this.sessionReader(connectionString) : undefined;
    this.scopedReaders = new Map(Object.entries(scopedConnections).map(([scope, url]) =>
      [scope.toLowerCase(), this.sessionReader(url)],
    ));
  }

  private sessionReader(url: string) {
    const connectionString = workforceSessionUrl(url);
    return { pool: postgresPool(connectionString, "reader"), connectionString };
  }

  close() {
    return Promise.all([...(this.reader ? [this.reader] : []), ...this.scopedReaders.values()].map(({ pool }) => pool.end()));
  }

  async query(principal: ReaderPrincipal, sql: string, signal?: AbortSignal, admit?: () => Promise<void>) {
    signal?.throwIfAborted();
    const scopeKey = `${principal.businessId}/${principal.ownerId}`.toLowerCase();
    let reader = this.scopedReaders.get(scopeKey);
    if (!reader && this.resolveReader) {
      const url = await this.resolveReader(principal);
      signal?.throwIfAborted();
      // Native role creation is transactionally idempotent. Concurrent cold
      // callers reuse the same local pool once the credentials resolve.
      reader = this.scopedReaders.get(scopeKey);
      if (!reader) {
        reader = this.sessionReader(url);
        this.scopedReaders.set(scopeKey, reader);
      }
    }
    reader ??= this.reader;
    if (!reader) throw new Error("Business reader is not scoped to this workspace and authorizing owner.");
    const { pool, connectionString } = reader;
    const connection = await pool.connect().catch(async (error: unknown) => {
      // An operator may rotate a role. Discard stale cached credentials on
      // authentication failure; a later request can resolve Vault again.
      if (this.resolveReader && error instanceof Error && "code" in error && error.code === "28P01"
          && this.scopedReaders.get(scopeKey) === reader) {
        this.scopedReaders.delete(scopeKey);
        await pool.end();
      }
      throw error;
    });
    let abort: (() => void) | undefined;
    let cancellation: Promise<boolean> | undefined;
    try {
      await connection.query("begin read only");
      await connection.query("set local search_path = aicafe_records, pg_catalog");
      // The observed upstream MCP deadline is about 60 seconds. Bound the
      // server statement itself rather than retrying orphan cleanup indefinitely.
      await connection.query("set local statement_timeout = '45s'");
      await connection.query("set local idle_in_transaction_session_timeout = '10s'");
      const { rows: [scope] } = await connection.query<ScopeCheck & ReaderBackend>(`
        with accessible_schemas as materialized (
          select oid from pg_catalog.pg_namespace
          where nspname not in ('pg_catalog', 'information_schema', 'aicafe_records')
            and has_schema_privilege(session_user, oid, 'USAGE')
        ), relations as materialized (
          select c.oid, c.relkind from pg_catalog.pg_class c
          join accessible_schemas n on n.oid = c.relnamespace
          where c.relkind in ('r', 'p', 'v', 'm', 'f', 'S')
        )
        select (select business_id from aicafe_records.reader_context) as business_id,
          (select owner_id from aicafe_records.reader_context) as owner_id,
          pg_backend_pid() as pid,
          (select backend_start::text from pg_stat_activity where pid = pg_backend_pid()) as backend_start,
          (select xact_start::text from pg_stat_activity where pid = pg_backend_pid()) as xact_start,
          current_user = session_user
          and pg_has_role(session_user, 'aicafe_business_reader', 'USAGE')
          and not exists (
            select 1 from pg_catalog.pg_roles r
            where r.rolname not in (session_user, 'aicafe_business_reader')
              and pg_has_role(session_user, r.oid, 'MEMBER')
          )
          and not exists (
            select 1 from pg_catalog.pg_roles r where r.rolname = session_user
              and (r.rolsuper or r.rolcreaterole or r.rolcreatedb or r.rolreplication or r.rolbypassrls)
          )
          and not exists (
            select 1 from relations c
            where case when c.relkind = 'S' then
                has_sequence_privilege(session_user, c.oid, 'USAGE, SELECT, UPDATE')
              else
                has_table_privilege(session_user, c.oid, 'SELECT, INSERT, UPDATE, REFERENCES, DELETE, TRUNCATE, TRIGGER')
                or exists (
                  select 1 from pg_catalog.pg_attribute a
                  where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
                    and a.attacl is not null
                    and has_column_privilege(session_user, c.oid, a.attnum, 'SELECT, INSERT, UPDATE, REFERENCES')
                )
              end
          )
          and not exists (
            select 1 from pg_catalog.pg_proc p
            join accessible_schemas n on n.oid = p.pronamespace
            where p.prosecdef
              and p.prorettype not in ('pg_catalog.trigger'::regtype, 'pg_catalog.event_trigger'::regtype)
              and has_function_privilege(session_user, p.oid, 'EXECUTE')
          ) as safe_role
      `);
      // Table rights include implicit/inherited privileges; only columns with an ACL can add column rights.
      // PUBLIC schema usage alone grants name lookup. Effective object grants
      // and callable definer routines can bypass the employee tenant boundary.
      if (!scope.safe_role || scope.business_id !== principal.businessId || scope.owner_id !== principal.ownerId) {
        throw new Error("Business reader is not scoped to this workspace and authorizing owner.");
      }
      // PostgreSQL's extended protocol accepts one statement per call, including
      // CTEs, joins, window functions, EXPLAIN and catalog queries.
      const statement: QueryArrayConfig & { queryMode: "extended" } = {
        text: sql, queryMode: "extended", rowMode: "array",
      };
      // Check the current grant after pool acquisition and scope validation.
      // No control connection remains held when the model statement starts.
      await admit?.();
      signal?.throwIfAborted();
      // This connection is always discarded. An end-of-socket error alone is
      // not evidence that the statement has stopped on the server.
      connection.on("error", () => {});
      const running = connection.query(statement).then(
        (result) => ({ result } as const), (error: unknown) => ({ error } as const),
      );
      const stopped = new Promise<null>((resolve) => {
        abort = () => {
          // Use a separate connection so a full reader pool cannot block signalling.
          cancellation ??= stopReader(connectionString, scope);
          // Even if termination cannot be confirmed, no result can escape.
          // Destroy the session and let the native statement deadline bound it.
          void cancellation.then(() => resolve(null));
        };
        signal?.addEventListener("abort", abort, { once: true });
        if (signal?.aborted) abort();
      });
      const completed = await Promise.race([running, stopped]);
      if (completed && "error" in completed) {
        const error = completed.error;
        if (!(error instanceof Error && "severity" in error && "code" in error)) {
          // One bounded native termination attempt. A lost socket is not proof
          // of server completion; the server statement timeout is the backstop.
          cancellation ??= stopReader(connectionString, scope);
          if (!await cancellation) console.warn("PostgreSQL reader termination unconfirmed");
        }
        throw error;
      }
      signal?.throwIfAborted();
      if (!completed) throw new Error("The scoped PostgreSQL backend stopped.");
      const { result } = completed;
      return {
        columns: result.fields.map(({ name, dataTypeID }) => ({ name, dataTypeID })),
        rows: result.rows,
      };
    } catch (error) {
      signal?.throwIfAborted();
      throw error;
    } finally {
      if (abort) signal?.removeEventListener("abort", abort);
      if (cancellation && !await cancellation) console.warn("PostgreSQL reader termination unconfirmed");
      // Never share model-controlled session state, locks or GUCs with another tool call.
      connection.release(true);
    }
  }
}
