import { handle } from "./handler.js";
Bun.serve({
  hostname: "127.0.0.1",
  port: Number(process.env.PORT || 3000),
  fetch(request) {
    return new URL(request.url).pathname === "/webhook"
      ? handle(request)
      : new Response(null, { status: 404 });
  },
});
