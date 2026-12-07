// Starts one disposable fixture for the whole run and seeds it through the owner API.
const { startApp, seed, verifyEmployeeMcp, verifyHostedTaskSecurity } = require("./app-fixture.cjs");

module.exports = async () => {
  const app = await startApp({ build: process.env.OWNER_APP_SKIP_BUILD !== "1" });
  let seeded;
  try {
    seeded=await seed(app);
    await verifyEmployeeMcp(app);
  } catch (error) {
    await app.stop();
    throw error;
  }
  process.env.OWNER_APP_URL = app.url;
  process.env.OWNER_APP_SUPABASE = app.supabase.url;
  process.env.OWNER_APP_AGENTS = app.agents.url;
  return async () => {
    try {
      if(process.env.AICAFE_NATIVE_ON_DEMAND_HOSTED==="1")await verifyHostedTaskSecurity(app,seeded);
    } finally { await app.stop(); }
  };
};
