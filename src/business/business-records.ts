import { Pool, type QueryArrayConfig } from "pg";

type ScopeCheck = { business_id: string | null; safe_role: boolean };

export class BusinessRecords {
  private readonly pool: Pool;

  constructor(connectionString: string) {
    this.pool = new Pool({ connectionString });
  }

  close() {
    return this.pool.end();
  }

  async query(businessId: string, sql: string) {
    const connection = await this.pool.connect();
    try {
      await connection.query("begin read only");
      await connection.query("set local search_path = aicafe_records, pg_catalog");
      const { rows: [scope] } = await connection.query<ScopeCheck>(`
        select (select id from aicafe_records.business) as business_id,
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
            select 1 from pg_catalog.pg_namespace n
            where n.nspname in ('public', 'auth', 'storage', 'vault', 'aicafe_workforce')
              and has_schema_privilege(session_user, n.oid, 'USAGE')
          ) as safe_role
      `);
      if (!scope.safe_role || scope.business_id !== businessId) throw new Error("Business reader is not scoped to this workspace.");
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
