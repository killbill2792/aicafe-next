// Starts one disposable fixture for the whole run and seeds it through the owner API.
const { startApp, seed } = require("./app-fixture.cjs");

module.exports = async () => {
  const app = await startApp({ build: process.env.OWNER_APP_SKIP_BUILD !== "1" });
  await seed(app);
  process.env.OWNER_APP_URL = app.url;
  process.env.OWNER_APP_SUPABASE = app.supabase.url;
  return async () => { await app.stop(); };
};
