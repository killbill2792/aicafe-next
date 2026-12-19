import { chromium } from "playwright-core";
import binary from "@sparticuz/chromium";
import { desktopController, desktopServer } from "./browser.mjs";

const token = process.env.DESKTOP_TOKEN;
const origins = JSON.parse(process.env.DESKTOP_ORIGINS);
if (!token || !origins.length) throw Error("Missing browser configuration");
delete process.env.DESKTOP_TOKEN;
const browser = await chromium.launch({
  executablePath: await binary.executablePath(),
  // Only pass what Chromium needs inside this disposable VM.
  // @sparticuz/chromium adds its bundled NSS and NSPR libraries on Vercel.
  env: { PATH: process.env.PATH, HOME: "/tmp", TMPDIR: "/tmp",
    LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH, FONTCONFIG_PATH: process.env.FONTCONFIG_PATH },
});
desktopServer(desktopController(browser, origins, JSON.parse(process.env.DESKTOP_SIGN_IN_URLS ?? "[]")), token).listen(8080, "0.0.0.0");
