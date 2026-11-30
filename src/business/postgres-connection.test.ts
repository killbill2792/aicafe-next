import { X509Certificate } from "node:crypto";
import { Client } from "pg";
import { describe, expect, it } from "vitest";
import { postgresConnection } from "./postgres-connection";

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
