import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { detectPaymentBoundary, scoreHtml } from "../skills/storescore/storescore.mjs";

const SCRIPT = fileURLToPath(new URL("../skills/storescore/storescore.mjs", import.meta.url));

const GOOD_PAGE = `<!doctype html><html><head><title>Example Store</title></head><body>
<header><nav>
<a href="/categories/shoes">Shoes</a><a href="/categories/clothing">Clothing</a>
<a href="/categories/electronics">Electronics</a><a href="/collections/home">Home</a>
<a href="/categories/sports">Sports</a><a href="/departments/books">Books</a>
<a href="/categories/toys">Toys</a><a href="/shop/grocery">Grocery</a>
<a href="/cart">Cart</a><a href="/contact">Contact us</a>
</nav>
<form role="search"><input type="search" name="search" placeholder="Search products"></form>
<select name="brand"><option>Brand</option><option>Acme</option></select>
<button>Filter</button>
<select name="sort"><option>Sort by price</option><option>Price: low to high</option></select>
</header>
<main>
${[1, 2, 3, 4, 5, 6, 7, 8]
  .map(
    (n) =>
      `<div class="card"><a href="/dp/B00${n}">Product ${n}</a><span>₹${n},299</span><button>Add to cart</button></div>`,
  )
  .join("\n")}
</main>
<footer>
<p>Email help@example.com or call +91 98765 43210</p>
<p>Returns and refunds: 30 day return policy. Shipping policy and delivery charges apply.</p>
<a href="/terms">Terms</a><a href="/privacy">Privacy</a>
</footer></body></html>`;

const BARE_PAGE =
  "<html><head><title>Shop</title></head><body><h1>Welcome</h1><p>We sell things. Come back soon.</p></body></html>";

const PARTIAL_PAGE = `<html><body>
<nav><a href="/categories/shoes">Shoes</a><a href="/categories/books">Books</a>
<a href="/cart">My cart</a><a href="/contact">Contact</a></nav>
<input type="search" name="q" placeholder="Search">
<a href="/product/red-shoe">Red shoe</a><span>₹1,499</span>
<a href="/product/blue-shoe">Blue shoe</a><span>Price on request</span>
<p>Write to sales@example.com for help.</p>
</body></html>`;

const CHECKOUT_PAGE = `<html><body><h1>Checkout</h1>
<form action="/checkout/pay" method="post">
<input name="cardNumber" autocomplete="cc-number">
<input name="expiry" autocomplete="cc-exp">
<button>Pay Now</button><button>Place Order</button>
</form></body></html>`;

function pageWithProducts(products, prices) {
  const links = Array.from(
    { length: products },
    (_value, index) => `<a href="/dp/ITEM${index}">Item ${index}</a>`,
  ).join("");
  const priceTags = Array.from(
    { length: prices },
    (_value, index) => `<span>₹${100 + index}</span>`,
  ).join("");
  return `<html><body>${links}${priceTags}</body></html>`;
}

function signalOf(result, id) {
  return result.signals.find((entry) => entry.id === id);
}

function runCli(args, input) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", input });
}

test("a complete store page scores full on every measured signal", () => {
  const result = scoreHtml(GOOD_PAGE, { url: "https://shop.example/search?q=shoes" });
  assert.equal(result.schema, "storescore/1");
  assert.equal(result.signals.length, 6);
  for (const entry of result.signals) assert.equal(entry.score, 1, entry.id);
  assert.equal(result.aggregate.score, 100);
  assert.deepEqual(result.aggregate.excludedSignals, ["load_behaviour"]);
  assert.equal(result.paymentBoundary.reached, false);
  assert.equal(signalOf(result, "listing_structure").measured.productCount, 8);
  assert.equal(signalOf(result, "price_visibility").measured.coverage, 1);
  assert.equal(signalOf(result, "trust_and_contact").measured.checksPresent, 6);
});

test("a bare page scores zero, not an error", () => {
  const result = scoreHtml(BARE_PAGE, { url: "https://shop.example/" });
  for (const entry of result.signals) assert.equal(entry.score, 0, entry.id);
  assert.equal(result.aggregate.score, 0);
});

test("partial page: per-signal ladders and the aggregate arithmetic", () => {
  const result = scoreHtml(PARTIAL_PAGE, { url: "https://shop.example/categories/shoes" });
  assert.equal(signalOf(result, "listing_structure").score, 0.4);
  assert.equal(signalOf(result, "price_visibility").score, 0.7);
  assert.equal(signalOf(result, "price_visibility").measured.coverage, 0.5);
  assert.equal(signalOf(result, "search_and_filters").score, 0.5);
  assert.equal(signalOf(result, "category_coverage").score, 0.4);
  assert.equal(signalOf(result, "trust_and_contact").score, 2 / 6);
  assert.equal(signalOf(result, "commerce_path").score, 0.5);
  // (25*.4 + 20*.7 + 15*.5 + 10*.4 + 15*(2/6) + 10*.5) / 95 * 100 = 47.89... -> 47.9
  assert.equal(result.aggregate.score, 47.9);
  const recomputed =
    Math.round(
      (1000 * result.signals.reduce((sum, entry) => sum + entry.weight * entry.score, 0)) /
        result.signals.reduce((sum, entry) => sum + entry.weight, 0),
    ) / 10;
  assert.equal(result.aggregate.score, recomputed);
});

test("listing and price ladders follow their stated thresholds", () => {
  const listingCases = [
    [0, 0],
    [1, 0.4],
    [3, 0.4],
    [4, 0.7],
    [7, 0.7],
    [8, 1],
  ];
  for (const [count, expected] of listingCases) {
    const result = scoreHtml(pageWithProducts(count, count));
    assert.equal(signalOf(result, "listing_structure").score, expected, `products=${count}`);
  }
  assert.equal(signalOf(scoreHtml(pageWithProducts(8, 7)), "price_visibility").score, 1);
  assert.equal(signalOf(scoreHtml(pageWithProducts(8, 4)), "price_visibility").score, 0.7);
  assert.equal(signalOf(scoreHtml(pageWithProducts(8, 2)), "price_visibility").score, 0.4);
  assert.equal(signalOf(scoreHtml(pageWithProducts(8, 0)), "price_visibility").score, 0);
  assert.equal(signalOf(scoreHtml(pageWithProducts(0, 3)), "price_visibility").score, 0);
});

test("load_behaviour is measured only when timing is supplied", () => {
  const fast = scoreHtml(GOOD_PAGE, {
    load: { elapsedMs: 2000, status: 200, bytes: 4096 },
  });
  assert.equal(signalOf(fast, "load_behaviour").score, 1);
  assert.deepEqual(fast.aggregate.excludedSignals, []);
  const blocked = scoreHtml(GOOD_PAGE, {
    load: { elapsedMs: 100, status: 403, bytes: 512 },
  });
  assert.equal(signalOf(blocked, "load_behaviour").score, 0);
  const slow = scoreHtml(GOOD_PAGE, {
    load: { elapsedMs: 20000, status: 200, bytes: 512 },
  });
  assert.equal(signalOf(slow, "load_behaviour").score, 0.2);
});

test("stop before pay: checkout pages and URLs are detected, listings are not", () => {
  const checkout = scoreHtml(CHECKOUT_PAGE, { url: "https://shop.example/checkout" });
  assert.equal(checkout.paymentBoundary.reached, true);
  assert.equal(checkout.paymentBoundary.stoppedBeforePay, true);
  assert.ok(checkout.paymentBoundary.evidence.includes("card-field"));
  assert.ok(checkout.paymentBoundary.evidence.includes("checkout-form-action"));
  assert.ok(checkout.paymentBoundary.evidence.some((item) => item.startsWith("payment-button:")));

  assert.equal(detectPaymentBoundary("", "https://shop.example/checkout").reached, true);
  assert.equal(detectPaymentBoundary("", "https://shop.example/payment").reached, true);
  assert.equal(detectPaymentBoundary("", "https://shop.example/products").reached, false);
  assert.equal(detectPaymentBoundary(GOOD_PAGE, "https://shop.example/search").reached, false);
});

test("a bot-check page is reported as served-page data, with a note", () => {
  const result = scoreHtml(
    "<html><body><p>Are you a robot? Please complete the captcha to continue.</p></body></html>",
  );
  assert.ok(result.notes.some((note) => note.includes("bot check")));
});

test("output schema shape is stable", () => {
  const result = scoreHtml(GOOD_PAGE, { url: "https://shop.example/" });
  assert.deepEqual(Object.keys(result), [
    "schema",
    "url",
    "aggregate",
    "signals",
    "paymentBoundary",
    "notes",
  ]);
  assert.deepEqual(Object.keys(result.aggregate), [
    "score",
    "max",
    "formula",
    "weightsUsed",
    "excludedSignals",
  ]);
  for (const entry of result.signals) {
    assert.deepEqual(Object.keys(entry), ["id", "weight", "score", "measured", "formula"]);
    assert.ok(entry.score >= 0 && entry.score <= 1, entry.id);
    assert.ok(typeof entry.formula === "string" && entry.formula.length > 0, entry.id);
  }
  assert.deepEqual(Object.keys(result.paymentBoundary), [
    "reached",
    "stoppedBeforePay",
    "evidence",
    "action",
  ]);
});

test("CLI refuses a checkout URL without fetching (exit 3)", () => {
  const refused = runCli(["--url", "https://127.0.0.1:9/checkout"]);
  assert.equal(refused.status, 3, refused.stderr);
  const body = JSON.parse(refused.stdout);
  assert.equal(body.error, "payment-boundary");
  assert.equal(body.paymentBoundary.stoppedBeforePay, true);
});

test("CLI scores HTML from stdin and flags a checkout page it is handed", () => {
  const scored = runCli(["--html", "-", "--url", "https://shop.example/search?q=x"], GOOD_PAGE);
  assert.equal(scored.status, 0, scored.stderr);
  const body = JSON.parse(scored.stdout);
  assert.equal(body.aggregate.score, 100);
  assert.equal(body.paymentBoundary.reached, false);

  const checkout = runCli(["--html", "-"], CHECKOUT_PAGE);
  assert.equal(checkout.status, 0, checkout.stderr);
  const checkoutBody = JSON.parse(checkout.stdout);
  assert.equal(checkoutBody.paymentBoundary.reached, true);
  assert.equal(checkoutBody.paymentBoundary.stoppedBeforePay, true);
});

test("CLI usage error exits 2", () => {
  const result = runCli([]);
  assert.equal(result.status, 2);
});

test("the skill file names the judge script and the stop-before-pay rule", () => {
  const skill = readFileSync(
    fileURLToPath(new URL("../skills/storescore/SKILL.md", import.meta.url)),
    "utf8",
  );
  assert.match(skill, /^---\nname: storescore\n/m);
  assert.match(skill, /storescore\.mjs/);
  assert.match(skill, /never purchase/i);
  assert.match(skill, /never enter payment details/i);
  assert.match(skill, /storescore\/1/);
});
