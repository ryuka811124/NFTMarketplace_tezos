// Shows push notifications. It keeps no pages and no data.

self.addEventListener("push", (event) => {
  const m = event.data ? event.data.json() : {};
  event.waitUntil(
    self.registration.showNotification(m.title || "Terrastra", {
      body: m.body || "",
      icon: "/brand/terrastra-mark.png",
      data: { href: typeof m.href === "string" && m.href.startsWith("/") && !m.href.startsWith("//") ? m.href : "/" },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(event.notification.data.href, self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((pages) => {
      const page = pages.find((p) => new URL(p.url).origin === self.location.origin);
      return page ? page.focus().then((p) => p.navigate(url)) : self.clients.openWindow(url);
    }),
  );
});
