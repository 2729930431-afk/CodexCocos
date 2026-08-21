"use strict";

const assert = require("node:assert/strict");
const http = require("node:http");
const test = require("node:test");
const { callTool, getHealth, listTools, normalizeEndpoint } = require("../scripts/lib/cocos-http-client");

test("normalizes a loopback MCP URL", () => {
  assert.equal(normalizeEndpoint({ baseUrl: "http://127.0.0.1:3000/mcp" }).toString(), "http://127.0.0.1:3000/");
  assert.throws(() => normalizeEndpoint({ baseUrl: "http://example.com:3000" }), /loopback/);
});

test("calls health, tools/list, and tools/call", async (t) => {
  const server = http.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      response.setHeader("content-type", "application/json");
      if (request.url === "/health") return response.end(JSON.stringify({ status: "ok", tools: 1 }));
      const rpc = JSON.parse(body);
      if (rpc.method === "tools/list") return response.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result: { tools: [{ name: "server_server_information" }] } }));
      response.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result: { content: [{ type: "text", text: "ok" }] } }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await getHealth({ baseUrl })).status, "ok");
  assert.equal((await listTools({ baseUrl })).tools.length, 1);
  assert.equal((await callTool({ baseUrl }, "server_server_information", { action: "get_port" })).content[0].text, "ok");
});
