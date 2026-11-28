import { createApplication } from "./app.js";

const onRender = process.env.RENDER === "true";
const production = onRender || process.env.NODE_ENV === "production";
const port = Number(process.env.PORT ?? 3000);
const host = onRender ? "0.0.0.0" : process.env.HOST ?? "127.0.0.1";

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT must be an integer between 1 and 65535.");
}

const { httpServer } = createApplication({ production });
httpServer.listen(port, host, () => {
  const browserHost = host === "0.0.0.0" || host === "::" ? "localhost" : host;
  console.info(`Bela za dvoje is running at http://${browserHost}:${port}/`);
  if (!production) console.info("Development frontend: http://localhost:5173/");
});
