import { createRequire } from "node:module";
import { Socket } from "node:net";
import axios from "axios";

// Route the SDKs' already signed requests through real HTTP. Keep the original
// path, method, query, body and headers. Fail closed even for an unknown SDK.
const connect = Socket.prototype.connect;
Socket.prototype.connect = function (...args) {
  const target = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (target?.host !== "127.0.0.1") throw Error("External connection blocked");
  return connect.apply(this, args);
};
export function redirect(origin) {
  for (const transport of [axios, createRequire(import.meta.url)("axios")]) {
    const send = transport.getAdapter("http");
    transport.defaults.adapter = (config) => {
      const url = new URL(config.url, config.baseURL);
      return send({
        ...config,
        proxy: false,
        baseURL: undefined,
        url: origin + url.pathname + url.search,
      });
    };
  }
}
if (process.env.FIXTURE_PORT)
  redirect("http://127.0.0.1:" + Number(process.env.FIXTURE_PORT));
