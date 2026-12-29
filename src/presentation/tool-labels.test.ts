import { expect, it } from "vitest";
import { sourceLine, toolLabel } from "./tool-labels";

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

it("says where an answer comes from in one line, once for each service and never by an internal name", () => {
  expect(sourceLine(["toast"])).toBe("Source: Toast");
  expect(sourceLine(["toast", "google_gmail", "toast", "web"])).toBe("Sources: Toast, Gmail, Web search");
  expect(sourceLine(["square", "composio_instagram", "composio_facebook", "google_drive", "google_sheets", "google_docs", "google_calendar", "computer"]))
    .toBe("Sources: Square, Instagram, Facebook, Google Drive, Google Sheets, Google Docs, Google Calendar, Café computer");
  expect(sourceLine(["some_provider"])).toBe("Source: Another connected service");
  expect(sourceLine([])).toBe("");
});
