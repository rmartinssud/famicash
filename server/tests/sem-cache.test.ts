import { describe, it, expect } from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";
import { familiaLogada } from "./helpers.js";

const app = createApp();

describe("API sem cache", () => {
  it("respostas da API vêm com Cache-Control: no-store", async () => {
    const config = await request(app).get("/api/config");
    expect(config.headers["cache-control"]).toBe("no-store");

    const { agent } = await familiaLogada(app, "Teste Cache");
    const lista = await agent.get("/api/transactions?month=2026-12");
    expect(lista.status).toBe(200);
    expect(lista.headers["cache-control"]).toBe("no-store");
  });

  it("sitemap e robots não são marcados como no-store", async () => {
    const robots = await request(app).get("/api/seo/robots.txt");
    expect(robots.headers["cache-control"]).not.toBe("no-store");
  });
});
