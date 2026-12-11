// Public Supabase Root 2021 CA, downloaded over HTTPS from the dashboard's
// certificate distribution endpoint. SHA-256: 80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA
// https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt
import { Pool, type ClientConfig } from "pg";
import { attachDatabasePool } from "@vercel/functions";

const supabaseRoot = "-----BEGIN CERTIFICATE-----\nMIIDxDCCAqygAwIBAgIUbLxMod62P2ktCiAkxnKJwtE9VPYwDQYJKoZIhvcNAQEL\nBQAwazELMAkGA1UEBhMCVVMxEDAOBgNVBAgMB0RlbHdhcmUxEzARBgNVBAcMCk5l\ndyBDYXN0bGUxFTATBgNVBAoMDFN1cGFiYXNlIEluYzEeMBwGA1UEAwwVU3VwYWJh\nc2UgUm9vdCAyMDIxIENBMB4XDTIxMDQyODEwNTY1M1oXDTMxMDQyNjEwNTY1M1ow\nazELMAkGA1UEBhMCVVMxEDAOBgNVBAgMB0RlbHdhcmUxEzARBgNVBAcMCk5ldyBD\nYXN0bGUxFTATBgNVBAoMDFN1cGFiYXNlIEluYzEeMBwGA1UEAwwVU3VwYWJhc2Ug\nUm9vdCAyMDIxIENBMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAqQXW\nQyHOB+qR2GJobCq/CBmQ40G0oDmCC3mzVnn8sv4XNeWtE5XcEL0uVih7Jo4Dkx1Q\nDmGHBH1zDfgs2qXiLb6xpw/CKQPypZW1JssOTMIfQppNQ87K75Ya0p25Y3ePS2t2\nGtvHxNjUV6kjOZjEn2yWEcBdpOVCUYBVFBNMB4YBHkNRDa/+S4uywAoaTWnCJLUi\ncvTlHmMw6xSQQn1UfRQHk50DMCEJ7Cy1RxrZJrkXXRP3LqQL2ijJ6F4yMfh+Gyb4\nO4XajoVj/+R4GwywKYrrS8PrSNtwxr5StlQO8zIQUSMiq26wM8mgELFlS/32Uclt\nNaQ1xBRizkzpZct9DwIDAQABo2AwXjALBgNVHQ8EBAMCAQYwHQYDVR0OBBYEFKjX\nuXY32CztkhImng4yJNUtaUYsMB8GA1UdIwQYMBaAFKjXuXY32CztkhImng4yJNUt\naUYsMA8GA1UdEwEB/wQFMAMBAf8wDQYJKoZIhvcNAQELBQADggEBAB8spzNn+4VU\ntVxbdMaX+39Z50sc7uATmus16jmmHjhIHz+l/9GlJ5KqAMOx26mPZgfzG7oneL2b\nVW+WgYUkTT3XEPFWnTp2RJwQao8/tYPXWEJDc0WVQHrpmnWOFKU/d3MqBgBm5y+6\njB81TU/RG2rVerPDWP+1MMcNNy0491CTL5XQZ7JfDJJ9CCmXSdtTl4uUQnSuv/Qx\nCea13BX2ZgJc7Au30vihLhub52De4P/4gonKsNHYdbWjg7OWKwNv/zitGDVDB9Y2\nCMTyZKG3XEu5Ghl1LEnI3QmEKsqaCLv12BnVjbkSeZsMnevJPs1Ye6TjjJwdik5P\no/bKiIz+Fq8=\n-----END CERTIFICATE-----\n";

/** Preserve native pg connection semantics and supply the missing Supabase CA. */
export function postgresConnection(connectionString: string): ClientConfig {
  const url = new URL(connectionString);
  const managedHost = /^(?:[a-z0-9-]+\.pooler\.supabase\.com|db\.[a-z0-9]+\.supabase\.co)$/.test(url.hostname);
  if (!managedHost || url.searchParams.get("sslmode") !== "verify-full"
      || ["ssl", "sslrootcert", "sslcert", "sslkey", "sslnegotiation"].some((key) => url.searchParams.has(key))) {
    return { connectionString };
  }
  // pg merges URL options over the explicit ssl object. Remove only the
  // already-verified verify-full option, replacing it with native strict TLS.
  url.searchParams.delete("sslmode");
  return { connectionString: url.toString(), ssl: { ca: supabaseRoot, rejectUnauthorized: true } };
}


/** Native pg pool, with Vercel's lifecycle integration so frozen serverless
 * instances do not hold idle session-pooler backends indefinitely. Fluid Compute
 * shares a module-level transaction pool across requests. Pinned sessions are
 * separate because they occupy a backend until discarded. */
export function postgresPool(connectionString: string, purpose: "transaction" | "session" | "reader" = "transaction") {
  const managed = process.env.VERCEL === "1";
  const pool = new Pool({
    ...postgresConnection(connectionString),
    // One pinned session per instance everywhere, so tests hold advisory locks exactly as production does.
    ...(purpose === "session" ? { max: 1 } : {}),
    ...(managed ? {
      // Keep the prior four-client control-pool baseline; it is not a global
      // database cap. Permit two independent queries on a shared scoped reader
      // pool (the verified same-instance concurrency case), without warming
      // idle sessions or expanding the existing advisory-lock pool.
      ...(purpose === "transaction" ? { max: 4, min: 1 }
        : { max: purpose === "reader" ? 2 : 1, min: 0 }),
      idleTimeoutMillis: 1000, connectionTimeoutMillis: 10000,
    } : {}),
  });
  // pg emits idle-client errors independently of query promises. Don't crash a
  // whole function or leak database configuration into its logs.
  pool.on("error", (error) => {
    const code = (error as { code?: unknown }).code;
    console.error("PostgreSQL idle client error", {
      code: typeof code === "string" && /^[A-Z0-9_]{1,32}$/.test(code) ? code : undefined,
    });
  });
  if (managed) attachDatabasePool(pool);
  return pool;
}


// Supavisor's documented transaction endpoint multiplexes short transactions
// across serverless clients. Keep the original session endpoint for advisory
// locks and model-controlled reader sessions; never change other providers.
export function workforceTransactionUrl(connectionString: string) {
  const url = new URL(connectionString);
  if (/^aws-[a-z0-9-]+\.pooler\.supabase\.com$/.test(url.hostname) && url.port === "5432") {
    url.port = "6543";
    return url.toString();
  }
  return connectionString;
}

/** Session state and backend-targeted cancellation require a pinned backend.
 * Only translate the documented Supavisor shared host/port pair. */
export function workforceSessionUrl(connectionString: string) {
  const url = new URL(connectionString);
  if (/^aws-[a-z0-9-]+\.pooler\.supabase\.com$/.test(url.hostname) && url.port === "6543") {
    url.port = "5432";
    return url.toString();
  }
  return connectionString;
}

/** Reuse the project's existing endpoint, never its privileged identity. */
export function scopedReaderUrl(controlUrl: string, login: string, password: string) {
  if (!/^aicafe_r_[0-9a-f]{48}$/.test(login) || !/^[0-9a-f]{64}$/.test(password))
    throw new Error("Invalid scoped reader credential");
  const url = new URL(workforceSessionUrl(controlUrl));
  if (/^aws-[a-z0-9-]+\.pooler\.supabase\.com$/.test(url.hostname)) {
    const project = decodeURIComponent(url.username).match(/\.([a-z0-9]+)$/)?.[1];
    if (!project) throw new Error("Shared pooler project identity unavailable");
    url.username = login + "." + project;
  } else {
    if (/^db\.[a-z0-9]+\.supabase\.co$/.test(url.hostname) && url.port === "6543") url.port = "5432";
    url.username = login;
  }
  url.password = password;
  // Never carry client certificates or connection startup options from the
  // control identity into the unprivileged login. Preserve verified TLS.
  for (const key of ["sslcert", "sslkey", "options", "user", "password"]) url.searchParams.delete(key);
  return url.toString();
}
