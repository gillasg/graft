// Test site routes for network waiting, always-on capture, failed navigation, page data, fetch
// classification and Referer/Origin headers.

const SLOW_PAGE = `<!doctype html><html><head><title>Slow</title></head><body>
<h1>Slow</h1>
<button id="load">Load</button>
<script>
  // One call while the page loads, so list() has something without start().
  fetch('/api/load');
  document.getElementById('load').onclick = function () {
    setTimeout(function () { fetch('/api/slow?from=click'); }, 150);
  };
</script></body></html>`;

// A Next-style page: the same items in __NEXT_DATA__ and in a JSON script tag, nested deeper.
const NEXT_PAGE = `<!doctype html><html><head><title>Next</title>
<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
  props: {
    pageProps: {
      items: [
        { id: 1, title: "Lamp", price: 20 },
        { id: 2, title: "Chair", price: 40 },
        { id: 3, title: "Desk", price: 90 },
      ],
    },
  },
})}</script>
<script type="application/json" id="state">${JSON.stringify({
  data: { rows: [{ id: 9, title: "Shelf" }] },
  page: 1,
})}</script>
</head><body><h1>Next</h1><div id="root"></div></body></html>`;

const PLAIN = `<!doctype html><html><head><title>Plain</title></head><body><h1>Plain</h1></body></html>`;

// Aborts its own request after 60 ms while the server holds the answer, so the capture sees a
// real loadingFailed with canceled: true rather than a failure.
const ABORT_PAGE = `<!doctype html><html><head><title>Abort</title></head><body><h1>Abort</h1>
<script>
  var controller = new AbortController();
  fetch('/api/abort', {signal: controller.signal}).catch(function () {});
  setTimeout(function () { controller.abort(); }, 60);
</script></body></html>`;

const FRAMED = `<!doctype html><html><head><title>Framed</title></head><body><h1>Framed</h1>
<script>fetch('/api/frame-child');</script></body></html>`;

/** A page whose iframe is on localhost: the same server, a different origin from 127.0.0.1. */
const FRAME_HOST = (port) =>
  `<!doctype html><html><head><title>Frames</title></head><body><h1>Frames</h1>
<iframe src="http://localhost:${port}/framed" width="320" height="200"></iframe></body></html>`;

/** The foreign Referer and Origin /api/referer accepts (Origin loses its slash in the browser). */
export const REFERER = "https://referrer.test/page";
export const ORIGIN = "https://app.test";

export function networkRoutes(request, response) {
  const url = new URL(request.url ?? "/", "http://localhost");
  if (url.pathname === "/slow") return html(response, SLOW_PAGE);
  if (url.pathname === "/next") return html(response, NEXT_PAGE);
  if (url.pathname === "/plain") return html(response, PLAIN);
  if (url.pathname === "/redirect") {
    response.statusCode = 302;
    response.setHeader("location", "/redirect-two");
    response.end();
    return true;
  }
  if (url.pathname === "/redirect-two") {
    response.statusCode = 302;
    response.setHeader("location", "/plain");
    response.end();
    return true;
  }
  if (url.pathname === "/abort") return html(response, ABORT_PAGE);
  if (url.pathname === "/api/abort") {
    // Holds the answer past the page's abort so the request is cancelled, not failed.
    setTimeout(() => {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ late: true }));
    }, 500);
    return true;
  }
  if (url.pathname === "/frame-host") return html(response, FRAME_HOST(request.socket.localPort));
  if (url.pathname === "/framed") return html(response, FRAMED);
  if (url.pathname === "/api/frame-child") {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ from: "frame" }));
    return true;
  }
  if (url.pathname === "/api/load") {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ loaded: true }));
    return true;
  }
  if (url.pathname === "/api/slow") {
    setTimeout(() => {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ ok: true, item: { id: 7, title: "Slow" } }));
    }, 300);
    return true;
  }
  if (url.pathname === "/api/referer") {
    // An API that checks where the call came from: only a request carrying these foreign values
    // passes, which the browser itself never sends.
    const referer = String(request.headers.referer ?? "");
    const origin = String(request.headers.origin ?? "").replace(/\/$/, "");
    if (referer !== REFERER || origin !== ORIGIN) {
      response.statusCode = 403;
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ error: "wrong origin", referer, origin }));
      return true;
    }
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ referer, origin }));
    return true;
  }
  if (url.pathname === "/stall") {
    // Never answers: browser.fetch's timeout has to end it.
    return true;
  }
  return false;
}

function html(response, body) {
  response.setHeader("content-type", "text/html");
  response.end(body);
  return true;
}
