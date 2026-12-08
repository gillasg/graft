// Runs in the page's own world, only while notification events are on (the worker registers it
// then and unregisters it when they are turned off). It wraps `new Notification()` and
// `registration.showNotification()` and posts each shown notification to Graft's isolated relay
// in the same tab. The page's call is passed through unchanged; nothing is blocked or delayed.

type Options = { body?: unknown; tag?: unknown } | undefined;

// Unbranded on purpose: nothing Graft puts in a page names Graft.
const KEY = "__nq7";
let installed = false;

function post(via: "page" | "worker", title: unknown, options: Options): void {
  try {
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
    window.postMessage(
      {
        [KEY]: {
          via,
          title: String(title ?? "").slice(0, 300),
          body: String(options?.body ?? "").slice(0, 2000),
          tag: String(options?.tag ?? "").slice(0, 200),
        },
      },
      location.origin,
    );
  } catch {
    // Reporting must never break the page's own notification.
  }
}

function install(): void {
  const scope = window as unknown as Record<string, unknown>;
  if (installed) return;
  installed = true;
  const Native = scope.Notification as typeof Notification | undefined;
  if (typeof Native === "function")
    scope.Notification = new Proxy(Native, {
      construct(target, args: unknown[], newTarget) {
        post("page", args[0], args[1] as Options);
        return Reflect.construct(target, args, newTarget) as object;
      },
    });
  const proto = (scope.ServiceWorkerRegistration as { prototype?: Record<string, unknown> })
    ?.prototype;
  const show = proto?.showNotification;
  if (proto && typeof show === "function")
    proto.showNotification = new Proxy(show, {
      apply(target, self, args: unknown[]) {
        post("worker", args[0], args[1] as Options);
        return Reflect.apply(target, self, args) as unknown;
      },
    });
}

install();
