import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { absoluteLiveUrl, liveServerLabel } = await jiti.import("./live-display.ts");

test("a server is named by its folder and the page it was started from", () => {
  assert.equal(liveServerLabel("/Users/me/site", "index.html"), "~/site/index.html");
  assert.equal(liveServerLabel("/Users/me/site/", "docs/a.html"), "~/site/docs/a.html");
  assert.equal(liveServerLabel("/srv/site", null), "/srv/site");
});

test("a path on Pi Web gets the origin the browser used; a full address stays", () => {
  assert.equal(
    absoluteLiveUrl("/api/live/p/AAAAAAAAAAAAAAAAAAAAAA/index.html", "https://pi.example.com:8443"),
    "https://pi.example.com:8443/api/live/p/AAAAAAAAAAAAAAAAAAAAAA/index.html",
  );
  assert.equal(absoluteLiveUrl("http://localhost:5000/index.html", "http://localhost:8888"), "http://localhost:5000/index.html");
});
