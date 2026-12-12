import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { presentedDocuments } from "./team";

const call = (name: string, args: unknown) => ({ type: "mcp_call", server_label: "aicafe", name, arguments: args });

describe("documents an employee showed the owner", () => {
  it("reads a Document element from a render_spec spec", () => {
    const spec = { spec: { root: "card", elements: {
      card: { type: "Card", props: { title: "Plan" }, children: ["doc"] },
      doc: { type: "Document", props: { title: "Weekly plan", byline: "Luna", markdown: "# Plan" } },
    } } };
    expect(presentedDocuments(call("render_spec", spec))).toEqual([{ title: "Weekly plan", byline: "Luna", markdown: "# Plan" }]);
  });
  it("still reads a Document from a saved call of the retired present tool", () => {
    const tree = { _type: "Col", children: [{ _type: "Document", title: "Brief", markdown: "Body" }] };
    expect(presentedDocuments(call("present", tree))).toEqual([{ title: "Brief", markdown: "Body" }]);
  });
  it("ignores other tools and other servers", () => {
    expect(presentedDocuments(call("render_chart", { spec: {} }))).toEqual([]);
    expect(presentedDocuments({ ...call("render_spec", {}), server_label: "toast" })).toEqual([]);
  });
});
