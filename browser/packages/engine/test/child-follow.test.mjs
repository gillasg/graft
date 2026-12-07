import assert from "node:assert/strict";
import test from "node:test";
import {
  childKind,
  focusAfterClose,
  hostOfUrl,
  isFollowable,
  pickChildTab,
  returnsToParent,
  siteOfHost,
} from "../dist/native-browser-child-follow.js";

const parent = "https://shop.example.com/cart";

test("co.uk-style suffixes count as one site", () => {
  assert.equal(siteOfHost("www.shop.example.co.uk"), "example.co.uk");
  assert.equal(siteOfHost("example.com"), "example.com");
  assert.equal(hostOfUrl("https://WWW.Example.COM/a"), "example.com");
  assert.equal(hostOfUrl("about:blank"), undefined);
});

test("a child is an auth popup, a checkout tab, or another page of the same site", () => {
  assert.equal(childKind("https://accounts.google.com/o/oauth2/auth", parent), "auth");
  assert.equal(childKind("https://shop.example.com/oauth/consent", parent), "auth");
  assert.equal(childKind("https://checkout.stripe.com/pay/cs_123", parent), "checkout");
  assert.equal(childKind("https://shop.example.com/checkout/payment", parent), "checkout");
  assert.equal(childKind("https://shop.example.com/orders/9", parent), "same-site");
  assert.equal(childKind("https://ads.tracker.net/click", parent), undefined);
});

test("blank windows and ads are not followed", () => {
  assert.equal(isFollowable("about:blank", parent), false);
  assert.equal(isFollowable("chrome://newtab", parent), false);
  assert.equal(isFollowable("https://ads.tracker.net/click", parent), false);
  assert.equal(isFollowable("https://accounts.google.com/signin", parent), true);
});

test("an auth popup is followed before a checkout tab or another same-site page", () => {
  const picked = pickChildTab(
    [
      { tabId: 1, url: "https://shop.example.com/orders/9", seenAt: 30 },
      { tabId: 2, url: "https://checkout.stripe.com/pay/x", seenAt: 20 },
      { tabId: 3, url: "https://accounts.google.com/signin", seenAt: 10 },
      { tabId: 4, url: "https://ads.tracker.net/click", seenAt: 40 },
    ],
    parent,
  );
  assert.equal(picked?.tabId, 3);
});

test("newest wins within the same kind", () => {
  const picked = pickChildTab(
    [
      { tabId: 1, url: "https://accounts.google.com/signin", seenAt: 10 },
      { tabId: 2, url: "https://github.com/login/oauth", seenAt: 20 },
    ],
    parent,
  );
  assert.equal(picked?.tabId, 2);
});

test("a child that lands back on the parent's site has come home", () => {
  assert.equal(returnsToParent("https://shop.example.com/account", parent), true);
  assert.equal(returnsToParent("https://checkout.stripe.com/pay/x", parent), false);
});

test("focus goes back to the parent when the followed child closes", () => {
  assert.equal(
    focusAfterClose({
      closedTabId: 9,
      parentTabId: 1,
      followedChildId: 9,
      activeTabId: 9,
    }),
    "parent",
  );
  assert.equal(
    focusAfterClose({ closedTabId: 9, parentTabId: 1, followedChildId: 9, activeTabId: 1 }),
    "none",
  );
  assert.equal(
    focusAfterClose({ closedTabId: 9, parentTabId: undefined, followedChildId: 9, activeTabId: 9 }),
    "none",
  );
  assert.equal(
    focusAfterClose({ closedTabId: 8, parentTabId: 1, followedChildId: 9, activeTabId: 8 }),
    "none",
  );
});
