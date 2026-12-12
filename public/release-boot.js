const workers = navigator.serviceWorker;
const workerURL = new URL("./sw.js", import.meta.url);
const legacyURL = new URL("/sw.js", location.origin);

async function registerShell() {
  const registration = await workers.register(workerURL, { scope: "/", updateViaCache: "none" });
  const installing = registration.installing;
  if (installing?.scriptURL === workerURL.href) {
    installing.addEventListener("statechange", () => {
      if (installing.state === "installed") installing.postMessage("activate-shell");
    });
  }
  if (registration.waiting?.scriptURL === workerURL.href) registration.waiting.postMessage("activate-shell");
}

async function replaceLegacyShell() {
  if (document.readyState !== "complete") {
    await new Promise(resolve => window.addEventListener("load", resolve, { once: true }));
  }
  let checkController, fallback;
  const controlled = new Promise(resolve => {
    checkController = () => {
      if (workers.controller?.scriptURL === workerURL.href) resolve();
    };
    workers.addEventListener("controllerchange", checkController);
    checkController();
  });
  try {
    // Let the old shell finish its page requests before starting the authenticated app.
    // The immutable asset graph can still start if the browser cannot activate the worker.
    await Promise.race([
      controlled,
      registerShell().then(() => controlled),
      new Promise(resolve => { fallback = setTimeout(resolve, 5000); }),
    ]);
  } finally {
    clearTimeout(fallback);
    workers.removeEventListener("controllerchange", checkController);
  }
}

async function boot() {
  if (workers?.controller?.scriptURL === legacyURL.href) await replaceLegacyShell().catch(() => {});
  else if (workers) registerShell().catch(() => {});
  return import("./app.js");
}

const app = boot();

export async function navigate(...args) {
  return (await app).navigate(...args);
}
