import { expect, it } from "vitest";
import { toolLabel } from "./tool-labels";

it("shows plain words for known tools and never an unknown tool's internal name", () => {
  expect(toolLabel("remember_lesson")).toBe("Saving a lesson");
  expect(toolLabel("some_new_internal_tool")).toBe("Working on a step");
  expect(toolLabel(undefined)).toBe("Working on a step");
});

it("names the service that did not connect", () => {
  expect(toolLabel("google_drive/initialize")).toBe("Connecting to Google Drive");
  expect(toolLabel("some_provider/initialize")).toBe("Connecting to a service");
  expect(toolLabel("initialize")).toBe("Connecting to the café's tools");
});
