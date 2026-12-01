import { describe, expect, it } from "vitest";
import { Op, PushRequest } from "./sync.ts";

const id = "3f1c2b8e-6f1a-4c3e-9a51-2d7b0e4f9c10";
const op_id = "9b2d1c4e-1111-4c3e-9a51-2d7b0e4f9c10";

describe("Op", () => {
  it("accepts a todo create with its fields", () => {
    const op = Op.parse({
      op_id,
      entity: "todo",
      kind: "create",
      id,
      fields: { title: "Buy milk", date: "2026-11-30", sort_key: "a0" },
    });
    expect(op).toMatchObject({ entity: "todo", kind: "create", fields: { title: "Buy milk", done: false } });
  });

  it("accepts a partial todo update with a base version", () => {
    const op = Op.parse({ op_id, entity: "todo", kind: "update", id, base_version: 3, fields: { description: "x" } });
    expect(op).toMatchObject({ base_version: 3, fields: { description: "x" } });
  });

  it("rejects fields the entity does not have or the client may not set", () => {
    const update = (fields: object) => ({ op_id, entity: "todo", kind: "update", id, base_version: 1, fields });
    expect(Op.safeParse(update({ done: true })).success).toBe(false); // done goes through set_done
    expect(Op.safeParse(update({ series_id: id })).success).toBe(false);
    expect(Op.safeParse(update({ version: 9 })).success).toBe(false);
    expect(
      Op.safeParse({ op_id, entity: "category", kind: "update", id, base_version: 1, fields: { title: "x" } }).success,
    ).toBe(false);
  });

  it("only allows set_done on todos", () => {
    const setDone = (entity: string) => ({ op_id, entity, kind: "set_done", id, base_version: 1, done: true });
    expect(Op.safeParse(setDone("todo")).success).toBe(true);
    expect(Op.safeParse(setDone("series")).success).toBe(false);
  });

  it("accepts series and category creates and deletes", () => {
    expect(
      Op.safeParse({
        op_id,
        entity: "series",
        kind: "create",
        id,
        fields: { title: "Gym", rule_type: "weekdays", weekdays: [1, 3], start_date: "2026-11-30" },
      }).success,
    ).toBe(true);
    expect(
      Op.safeParse({ op_id, entity: "category", kind: "create", id, fields: { name: "Work", color: "#112233" } })
        .success,
    ).toBe(true);
    expect(Op.safeParse({ op_id, entity: "category", kind: "delete", id, base_version: 2 }).success).toBe(true);
  });
});

describe("Op values Postgres can store", () => {
  const update = (fields: object) => ({ op_id, entity: "todo", kind: "update", id, base_version: 1, fields });
  const ok = (fields: object) => Op.safeParse(update(fields)).success;

  it("bounds duration_min to the integer column", () => {
    expect(ok({ duration_min: 2_147_483_647 })).toBe(true);
    expect(ok({ duration_min: 2_147_483_648 })).toBe(false);
  });

  it("rejects text Postgres refuses (NUL) or absurdly long", () => {
    expect(ok({ title: "a\u0000b" })).toBe(false);
    expect(ok({ description: "x".repeat(100_001) })).toBe(false);
    expect(ok({ title: "x".repeat(1001) })).toBe(false);
    expect(ok({ sort_key: "a".repeat(10_001) })).toBe(false);
    expect(ok({ title: "x".repeat(1000), description: "y".repeat(100_000) })).toBe(true);
    const cat = (name: string) =>
      Op.safeParse({ op_id, entity: "category", kind: "create", id, fields: { name, color: "#112233" } }).success;
    expect(cat("x".repeat(1001))).toBe(false);
  });

  it("rejects year 0000, which Postgres dates don't have", () => {
    expect(ok({ date: "0000-01-01" })).toBe(false);
    expect(ok({ date: "0001-01-01" })).toBe(true);
  });
});

describe("PushRequest", () => {
  it("is an ordered list of ops from one device", () => {
    expect(PushRequest.parse({ device_id: id, ops: [] })).toEqual({ device_id: id, ops: [] });
  });

  it("requires the device id to be a UUID", () => {
    expect(PushRequest.safeParse({ ops: [] }).success).toBe(false);
    expect(PushRequest.safeParse({ device_id: "laptop", ops: [] }).success).toBe(false);
  });
});
