import { Client, Pool, type QueryArrayConfig } from "pg";

type ScopeCheck = { business_id: string | null; owner_id: string | null; safe_role: boolean };

export class BusinessRecords {
  private readonly reader: { pool: Pool; connectionString: string };
  private readonly scopedReaders: ReadonlyMap<string, BusinessRecords["reader"]>;

  constructor(connectionString: string, scopedConnections: Readonly<Record<string, string>> = {}) {
    this.reader = { pool: new Pool({ connectionString }), connectionString };
    this.scopedReaders = new Map(Object.entries(scopedConnections).map(([scope, connectionString]) =>
      [scope.toLowerCase(), { pool: new Pool({ connectionString }), connectionString }],
    ));
  }

  close() {
    return Promise.all([this.reader, ...this.scopedReaders.values()].map(({ pool }) => pool.end()));
  }

  async query(principal: { businessId: string; ownerId: string }, sql: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const scopeKey = `${principal.businessId}/${principal.ownerId}`.toLowerCase();
    const { pool, connectionString } = this.scopedReaders.get(scopeKey) ?? this.reader;
    const connection = await pool.connect();
    let abort: (() => void) | undefined;
    let cancellation: Promise<void> | undefined;
    try {
      await connection.query("begin read only");
      await connection.query("set local search_path = aicafe_records, pg_catalog");
      const { rows: [scope] } = await connection.query<ScopeCheck & { pid: number }>(`
        select (select business_id from aicafe_records.reader_context) as business_id,
          (select owner_id from aicafe_records.reader_context) as owner_id,
          pg_backend_pid() as pid,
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
            select 1 from pg_catalog.pg_class c
            join pg_catalog.pg_namespace n on n.oid = c.relnamespace
            where n.nspname not in ('pg_catalog', 'information_schema', 'aicafe_records')
              and has_schema_privilege(session_user, n.oid, 'USAGE')
              and case
                when c.relkind in ('r', 'p', 'v', 'm', 'f') then
                  has_any_column_privilege(session_user, c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
                  or has_table_privilege(session_user, c.oid, 'DELETE, TRUNCATE, TRIGGER')
                when c.relkind = 'S' then
                  has_sequence_privilege(session_user, c.oid, 'USAGE, SELECT, UPDATE')
                else false
              end
          )
          and not exists (
            select 1 from pg_catalog.pg_proc p
            join pg_catalog.pg_namespace n on n.oid = p.pronamespace
            where n.nspname not in ('pg_catalog', 'information_schema', 'aicafe_records')
              and p.prosecdef
              and p.prorettype not in ('pg_catalog.trigger'::regtype, 'pg_catalog.event_trigger'::regtype)
              and has_schema_privilege(session_user, n.oid, 'USAGE')
              and has_function_privilege(session_user, p.oid, 'EXECUTE')
          ) as safe_role
      `);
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
      signal?.throwIfAborted();
      const running = connection.query(statement);
      // The scoped login can stop its own disposable backend. Termination also
      // interrupts a statement waiting on a lock or one just reaching the backend.
      // Use a separate client so an exhausted reader pool can still cancel work.
      const interrupted = new Promise<never>((_, reject) => {
        abort = () => {
          const cancel = new Client({ connectionString, connectionTimeoutMillis: 5_000 });
          connection.on("error", () => {}); // A terminated checked-out connection is always discarded.
          cancellation = (async () => {
            try {
              await cancel.connect();
              await cancel.query("select pg_terminate_backend($1, 5000)", [scope.pid]);
            } catch {
              // Closing the original connection below is also required if cancellation cannot connect.
            } finally {
              await cancel.end().catch(() => {});
              reject(signal?.reason);
            }
          })();
        };
        signal?.addEventListener("abort", abort, { once: true });
      });
      const result = await Promise.race([running, interrupted]);
      signal?.throwIfAborted();
      return {
        columns: result.fields.map(({ name, dataTypeID }) => ({ name, dataTypeID })),
        rows: result.rows,
      };
    } catch (error) {
      signal?.throwIfAborted();
      throw error;
    } finally {
      if (abort) signal?.removeEventListener("abort", abort);
      await cancellation;
      // Never share model-controlled session state, locks or GUCs with another tool call.
      connection.release(true);
    }
  }
}
