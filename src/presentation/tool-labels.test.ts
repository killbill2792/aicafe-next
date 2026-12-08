import { expect, it } from "vitest";
import { toolLabel } from "./tool-labels";

it("shows plain words for known tools and never an unknown tool's internal name", () => {
  expect(toolLabel("remember_cafe_knowledge")).toBe("Saving a café finding");
  expect(toolLabel("toast_read")).toBe("Checking current café data");
  expect(toolLabel("some_new_internal_tool")).toBe("Working on a step");
  expect(toolLabel(undefined)).toBe("Working on a step");
});
