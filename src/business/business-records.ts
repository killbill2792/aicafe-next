import { Pool, type QueryArrayConfig } from "pg";

type ScopeCheck = { business_id: string | null; owner_id: string | null; safe_role: boolean };

export class BusinessRecords {
  private readonly pool: Pool;
  private readonly scopedPools: ReadonlyMap<string, Pool>;

  constructor(connectionString: string, scopedConnections: Readonly<Record<string, string>> = {}) {
    this.pool = new Pool({ connectionString });
    this.scopedPools = new Map(Object.entries(scopedConnections).map(([scope, connectionString]) =>
      [scope.toLowerCase(), new Pool({ connectionString })],
    ));
  }

  close() {
    return Promise.all([this.pool, ...this.scopedPools.values()].map((pool) => pool.end()));
  }

  async query(principal: { businessId: string; ownerId: string }, sql: string) {
    const scopeKey = `${principal.businessId}/${principal.ownerId}`.toLowerCase();
    const connection = await (this.scopedPools.get(scopeKey) ?? this.pool).connect();
    try {
      await connection.query("begin read only");
      await connection.query("set local search_path = aicafe_records, pg_catalog");
      const { rows: [scope] } = await connection.query<ScopeCheck>(`
        select (select business_id from aicafe_records.reader_context) as business_id,
          (select owner_id from aicafe_records.reader_context) as owner_id,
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
      const result = await connection.query(statement);
      return {
        columns: result.fields.map(({ name, dataTypeID }) => ({ name, dataTypeID })),
        rows: result.rows,
      };
    } finally {
      // Never share model-controlled session state, locks or GUCs with another tool call.
      connection.release(true);
    }
  }
}
