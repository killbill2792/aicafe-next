// Starts one disposable fixture for the whole run and seeds it through the owner API.
const { startApp, seed, verifyEmployeeMcp } = require("./app-fixture.cjs");

module.exports = async () => {
  const app = await startApp({ build: process.env.OWNER_APP_SKIP_BUILD !== "1" });
  try {
    await seed(app);
    await verifyEmployeeMcp(app);
  } catch (error) {
    await app.stop();
    throw error;
  }
  process.env.OWNER_APP_URL = app.url;
  process.env.OWNER_APP_SUPABASE = app.supabase.url;
  process.env.OWNER_APP_AGENTS = app.agents.url;
  return async () => {
    await app.stop();
  };
};
