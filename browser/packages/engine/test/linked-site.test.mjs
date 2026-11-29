import assert from "node:assert/strict";
import test from "node:test";

const { linkedSiteFor } = await import("../dist/native-browser-linked-site.js");

// Batch 3 (IMDb): the sign-up ran on Amazon's page, reached from imdb.com, which names imdb.com
// as where to go back (in openid.return_to, or inside the base64 siteState).
test("a sign-up reached from a site that the page sends back to is linked to it", () => {
  const signin =
    "https://www.amazon.com/ap/signin?openid.return_to=https%3A%2F%2Fwww.imdb.com%2Fregistration%2Fap-signin-handler%2Fimdb_amazon%2F&openid.mode=checkid_setup";
  assert.equal(linkedSiteFor(signin, "imdb.com"), "imdb.com");
  const state = btoa(JSON.stringify({ redirectTo: "https://www.imdb.com", loginContext: "x" }));
  const register = `https://www.amazon.com/ap/register?clientContext=1&siteState=${state}`;
  assert.equal(linkedSiteFor(register, "imdb.com"), "imdb.com");
});

test("no link without both the tab's own history and the page's return address", () => {
  const signin = "https://www.amazon.com/ap/signin?openid.return_to=https%3A%2F%2Fwww.imdb.com%2F";
  assert.equal(linkedSiteFor(signin, undefined), undefined, "the tab did not come from there");
  assert.equal(linkedSiteFor(signin, "evil.example"), undefined, "the page does not go back there");
  assert.equal(linkedSiteFor("https://www.amazon.com/ap/signin", "imdb.com"), undefined);
  assert.equal(
    linkedSiteFor(
      "https://www.amazon.com/ap/signin?next=https%3A%2F%2Fimdb.com.evil.example%2F",
      "imdb.com",
    ),
    undefined,
    "a look-alike host is not the site",
  );
  assert.equal(
    linkedSiteFor("https://www.amazon.com/ap/signin?q=imdb.com", "imdb.com"),
    undefined,
    "the bare word is not an address",
  );
  assert.equal(
    linkedSiteFor("https://www.imdb.com/?r=https://www.imdb.com/", "imdb.com"),
    undefined,
  );
});
