import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { renderGenerativeUI } from "@assistant-ui/generative-ui/react";
import { employeeComponentSchemas } from "../application/generative-ui";
import { dispatchRoutineProposalAction, promptAnswers, ownerComponentLibrary } from "./rich";
import { NavContext, type Nav } from "./ui";

it("renders every component employees are given, and nothing else", () => {
  expect(Object.keys(ownerComponentLibrary).sort()).toEqual(Object.keys(employeeComponentSchemas).sort());
});

it("draws a composed tree with Assistant UI's vocabulary", () => {
  const tree = { _type: "Card", title: "This week", children: [
    { _type: "Fact", label: "Net sales", value: "$2,370", delta: "+8%" },
    { _type: "Table", columns: [{ label: "Item" }, { label: "Qty", format: { kind: "number" } }], rows: [["Milk", 4]] },
  ] };
  const html = renderToStaticMarkup(<div data-aui="root">{renderGenerativeUI(tree, ownerComponentLibrary, { status: "done" })}</div>);
  expect(html).toContain('data-aui="card"');
  expect(html).toContain("Net sales");
  expect(html).toContain("<table");
  expect(html).toContain(">Milk<");
});

it("opens a presented document beside the conversation", () => {
  const openPanel = vi.fn();
  const html = renderToStaticMarkup(
    <NavContext.Provider value={{ openPanel } as unknown as Nav}>
      {renderGenerativeUI({ _type: "Document", title: "Weekly report", byline: "Luna", markdown: "# Sales" }, ownerComponentLibrary, { status: "done" })}
    </NavContext.Provider>,
  );
  expect(html).toContain("Weekly report");
  expect(html).toContain("Open");
});

it("returns every action in a prompt to the employee as the owner's answer", () => {
  const action = { type: "approve", orderId: "48213", $input: { note: "Leave at the door" } };
  expect(promptAnswers.dispatch(action)).toEqual(action);
  expect(promptAnswers.has("anything")).toBe(true);
});

it("sends Add to the existing owner-authorized routine endpoint with a stable retry ID", async () => {
  const request = vi.fn(async (_path: string, _init: RequestInit & { json?: unknown }) => ({ id: "native-routine" }));
  const record = vi.fn(async (_action: unknown) => {});
  const complete = vi.fn();
  const options = {
    employeeId: "00000000-0000-4000-8000-000000000001",
    toolCallId: "call_native_present_1",
    request,
    record,
    complete,
  };
  const action = {
    type: "routine_add",
    routine: {
      type: "periodic",
      name: "Weekly stock review",
      expression: "0 9 * * 1",
      timezone: "America/Los_Angeles",
      instructions: "Review stock exceptions and report verified findings.",
    },
  };

  await dispatchRoutineProposalAction(options, action);
  await dispatchRoutineProposalAction(options, action);

  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[0]?.[0]).toBe("/api/workforce/00000000-0000-4000-8000-000000000001/routines");
  const first = request.mock.calls[0]?.[1]?.json as Record<string, unknown>;
  const second = request.mock.calls[1]?.[1]?.json as Record<string, unknown>;
  expect(first).toMatchObject({
    type: "periodic",
    name: "Weekly stock review",
    expression: "0 9 * * 1",
    timezone: "America/Los_Angeles",
    instructions: "Review stock exceptions and report verified findings.",
  });
  expect(first.requestId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(second.requestId).toBe(first.requestId);
  expect(record).toHaveBeenLastCalledWith({ type: "routine_add", requestId: first.requestId, routineName: "Weekly stock review", routineId: "native-routine", toolCallId: options.toolCallId });
  expect(complete).toHaveBeenNthCalledWith(1, { status: "added", name: "Weekly stock review", routineId: "native-routine" });
  expect(complete).toHaveBeenNthCalledWith(2, { status: "added", name: "Weekly stock review", routineId: "native-routine" });
});

it("dismisses a native proposal without creating a routine and persists its native UI action", async () => {
  const request = vi.fn(async (_path: string, _init: RequestInit & { json?: unknown }) => ({}));
  const record = vi.fn(async (_action: unknown) => {});
  const complete = vi.fn();
  await dispatchRoutineProposalAction({
    employeeId: "00000000-0000-4000-8000-000000000001",
    toolCallId: "call_native_present_2",
    request,
    record,
    complete,
  }, { type: "routine_dismiss" });

  expect(request).not.toHaveBeenCalled();
  expect(record).toHaveBeenCalledWith({ type: "routine_dismiss", toolCallId: "call_native_present_2" });
  expect(complete).toHaveBeenCalledWith({ status: "dismissed" });
});

it("rejects incomplete routine proposals before calling the native endpoint", async () => {
  const request = vi.fn(async (_path: string, _init: RequestInit & { json?: unknown }) => ({}));
  await expect(dispatchRoutineProposalAction({
    employeeId: "00000000-0000-4000-8000-000000000001",
    toolCallId: "call_native_present_3",
    request,
    record: vi.fn(async (_action: unknown) => {}),
    complete: vi.fn(),
  }, { type: "routine_add", routine: { type: "periodic", name: "Missing schedule" } })).rejects.toThrow("incomplete");
  expect(request).not.toHaveBeenCalled();
});
