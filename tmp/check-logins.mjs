import { login } from "./lib.mjs";
for (const email of ["lite@ripple.local", "free@ripple.local", "pro@ripple.local", "editor@ripple.local", "newtest@ripple.local"]) {
  let browser;
  try {
    const s = await login(email);
    browser = s.browser;
    console.log("OK  ", email, "->", s.page.url());
  } catch (e) {
    console.log("FAIL", email, "::", e.message.slice(0, 200));
  } finally {
    if (browser) await browser.close();
  }
}
