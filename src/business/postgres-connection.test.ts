import { X509Certificate } from "node:crypto";
import { Client } from "pg";
import { describe, expect, it } from "vitest";
import { postgresConnection, postgresPool, workforceTransactionUrl, workforceSessionUrl, scopedReaderUrl } from "./postgres-connection";
import { vi } from "vitest";

describe("Supabase verified TLS", () => {
  it("uses the published CA without allowing the pg URL to overwrite native TLS options", () => {
    const url = "postgresql://test:test@aws-0-us-east-1.pooler.supabase.com:5432/postgres?sslmode=verify-full";
    const config = postgresConnection(url);
    expect(config.ssl).toMatchObject({ rejectUnauthorized: true });
    expect(new URL(config.connectionString!).searchParams.has("sslmode")).toBe(false);
    const ssl = config.ssl as { ca: string; rejectUnauthorized: boolean };
    expect(new X509Certificate(ssl.ca).fingerprint256).toBe("80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA");
    const client = new Client(config) as unknown as { connectionParameters: { ssl: typeof ssl; host: string } };
    expect(client.connectionParameters.ssl).toEqual(ssl);
    expect(client.connectionParameters.host).toBe("aws-0-us-east-1.pooler.supabase.com");
  });

  it("preserves fixture and explicitly configured alternative native connections", () => {
    for (const url of [
      "postgresql://fixture@127.0.0.1:5432/aicafe_workforce_test",
      "postgresql://fixture@elsewhere.example:5432/postgres?sslmode=verify-full",
      "postgresql://fixture@aws-0-us-east-1.pooler.supabase.com:5432/postgres?sslmode=verify-full&sslrootcert=/path/to/other.crt",
    ]) expect(postgresConnection(url)).toEqual({ connectionString: url });
  });
});

it("bounds native serverless PostgreSQL pools and retains verified TLS", async () => {
  vi.stubEnv("VERCEL", "1");
  const pool = postgresPool("postgresql://test:test@aws-0-us-east-1.pooler.supabase.com:5432/postgres?sslmode=verify-full");
  try {
    expect(pool.options).toMatchObject({ max: 4, min: 1, idleTimeoutMillis: 1000, connectionTimeoutMillis: 10000,
      ssl: { rejectUnauthorized: true } });
    expect(pool.listenerCount("release")).toBeGreaterThan(0);
    expect(pool.listenerCount("error")).toBeGreaterThan(0);
  } finally { await pool.end(); vi.unstubAllEnvs(); }
});

it("keeps backend-pinned sessions separate without a warm minimum", async () => {
  vi.stubEnv("VERCEL", "1");
  const pool = postgresPool("postgresql://fixture@127.0.0.1:5432/test", "session");
  const reader = postgresPool("postgresql://fixture@127.0.0.1:5432/test", "reader");
  try {
    expect(pool.options).toMatchObject({ max: 1, min: 0 });
    expect(reader.options).toMatchObject({ max: 2, min: 0, connectionTimeoutMillis: 10000 });
  } finally { await Promise.all([pool.end(), reader.end()]); vi.unstubAllEnvs(); }
});


it("uses Supavisor transaction pooling for ordinary workforce operations only", () => {
  const session = "postgresql://fixture:fixture@aws-0-us-east-1.pooler.supabase.com:5432/postgres?sslmode=verify-full";
  const transaction = workforceTransactionUrl(session);
  expect(new URL(transaction).port).toBe("6543");
  expect(postgresConnection(transaction).ssl).toMatchObject({ rejectUnauthorized: true });
  expect(workforceTransactionUrl(transaction)).toBe(transaction);
  expect(workforceSessionUrl(transaction)).toBe(session);
  expect(workforceSessionUrl(session)).toBe(session);
  expect(workforceTransactionUrl("postgresql://fixture@127.0.0.1:5432/test")).toBe("postgresql://fixture@127.0.0.1:5432/test");
});

it("derives scoped login from the existing shared project endpoint without inheriting control credentials", () => {
  const login="aicafe_r_"+"a".repeat(48),password="b".repeat(64);
  const url=new URL(scopedReaderUrl("postgresql://control.project:old@aws-0-us-east-1.pooler.supabase.com:6543/postgres?sslmode=verify-full&options=-c%20role%3Dpostgres",login,password));
  expect(url.username).toBe(login+".project");
  expect(url.password).toBe(password);
  expect(url.port).toBe("5432");
  expect(url.searchParams.get("sslmode")).toBe("verify-full");
  expect(url.searchParams.has("options")).toBe(false);
  expect(new URL(scopedReaderUrl("postgresql://control:old@127.0.0.1:5432/test",login,password)).username).toBe(login);
  expect(()=>scopedReaderUrl("postgresql://control:old@127.0.0.1:5432/test","postgres",password)).toThrow("Invalid scoped reader");
});
