import { describe, it, expect } from "vitest";
import { createApp } from "../src/app.js";
import { familiaLogada } from "./helpers.js";

const app = createApp();

// Criar categoria pelo "+" do formulário usa o mesmo POST /api/categories
describe("POST /api/categories: nome repetido", () => {
  it("recusa nome repetido (sem diferenciar maiúsculas) no mesmo tipo e nível; aceita em outro tipo ou como subcategoria", async () => {
    const f = await familiaLogada(app, "Ana Rapida");
    const base = { color: "#22c55e", icon: "cart" };

    const criar = await f.agent.post("/api/categories").send({ ...base, name: "Pets", type: "EXPENSE" });
    expect(criar.status, JSON.stringify(criar.body)).toBe(201);
    expect(criar.body).toMatchObject({ name: "Pets", type: "EXPENSE", parentId: null });

    const repetida = await f.agent.post("/api/categories").send({ ...base, name: " pets ", type: "EXPENSE" });
    expect(repetida.status).toBe(409);
    expect(repetida.body.error).toBe("Já existe uma categoria com esse nome.");
    expect(repetida.body.detalhes.name).toEqual(["Já existe uma categoria com esse nome."]);

    expect((await f.agent.post("/api/categories").send({ ...base, name: "Pets", type: "INCOME" })).status).toBe(201);
    expect((await f.agent.post("/api/categories").send({ ...base, name: "Pets", type: "EXPENSE", parentId: criar.body.id })).status).toBe(201);
  });
});
