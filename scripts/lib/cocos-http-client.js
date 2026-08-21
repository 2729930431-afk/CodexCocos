"use strict";

const http = require("http");
const https = require("https");

let nextRequestId = 1;

function normalizeEndpoint(options = {}) {
  const configured = options.baseUrl || process.env.CODEX_COCOS_URL;
  const raw = configured || `http://127.0.0.1:${Number(options.port || 3000)}`;
  const url = new URL(raw);
  if (!/^https?:$/.test(url.protocol)) {
    throw new Error(`Unsupported Cocos MCP protocol: ${url.protocol}`);
  }
  if (!options.allowRemote && !["127.0.0.1", "localhost", "::1", "[::1]"].includes(url.hostname)) {
    throw new Error("CodexCocos only connects to loopback by default. Pass allowRemote:true for an intentional remote endpoint.");
  }
  url.pathname = url.pathname.replace(/\/(mcp|health)\/?$/, "").replace(/\/$/, "");
  return url;
}

function requestJson(options, route, method = "GET", payload) {
  const endpoint = normalizeEndpoint(options);
  endpoint.pathname = `${endpoint.pathname}${route}`.replace(/\/+/g, "/");
  const body = payload === undefined ? null : JSON.stringify(payload);
  const transport = endpoint.protocol === "https:" ? https : http;
  const timeoutMs = Math.max(100, Number(options.timeoutSeconds || 5) * 1000);

  return new Promise((resolve, reject) => {
    const request = transport.request(endpoint, {
      method,
      headers: body ? {
        "content-type": "application/json",
        "content-length": Buffer.byteLength(body),
      } : undefined,
    }, (response) => {
      let responseBody = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => {
        responseBody += chunk;
        if (responseBody.length > 16 * 1024 * 1024) {
          request.destroy(new Error("Cocos MCP response exceeded 16 MiB."));
        }
      });
      response.on("end", () => {
        let parsed;
        try {
          parsed = responseBody ? JSON.parse(responseBody) : null;
        } catch (error) {
          reject(new Error(`Cocos MCP returned invalid JSON (${response.statusCode}): ${error.message}`));
          return;
        }
        if ((response.statusCode || 500) >= 400) {
          reject(new Error(`Cocos MCP HTTP ${response.statusCode}: ${JSON.stringify(parsed)}`));
          return;
        }
        resolve(parsed);
      });
    });
    request.setTimeout(timeoutMs, () => request.destroy(new Error(`Cocos MCP request timed out after ${timeoutMs}ms.`)));
    request.on("error", reject);
    if (body) request.write(body);
    request.end();
  });
}

async function callMcp(options, method, params = {}) {
  const response = await requestJson(options, "/mcp", "POST", {
    jsonrpc: "2.0",
    id: nextRequestId++,
    method,
    params,
  });
  if (response && response.error) {
    throw new Error(response.error.message || JSON.stringify(response.error));
  }
  return response ? response.result : null;
}

function getHealth(options = {}) {
  return requestJson(options, "/health");
}

function listTools(options = {}) {
  return callMcp(options, "tools/list");
}

function callTool(options = {}, name, args = {}) {
  return callMcp(options, "tools/call", { name, arguments: args });
}

module.exports = { callMcp, callTool, getHealth, listTools, normalizeEndpoint, requestJson };
