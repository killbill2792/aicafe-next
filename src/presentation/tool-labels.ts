import { connectionStep } from "../application/conversation-contract";

/**
 * What the owner reads for a tool call. Employees' tools have internal names; the owner sees plain words about what
 * the employee is doing, never how the product is wired. A tool without a label here is shown generically, so a
 * new internal tool never leaks its name to the screen.
 */
const labels: Record<string, string> = {
  presentation_error: "Couldn’t update the card",
  employee_profile: "Reading their own role",
  query_business: "Looking at the business records",
  employee_lessons: "Recalling what they've learned",
  remember_lesson: "Saving a lesson",
  propose_plan: "Writing a plan",
  revise_lesson: "Updating a lesson",
  list_coworkers: "Checking who can help",
  message_coworker: "Messaging a colleague",
  ask_coworker: "Asking a colleague", // Historical transcript label only
  computer: "Using the café computer",
  request_desktop_handoff: "Asking for your help on the computer",
  run_hosted_task: "Using hosted execution", // Historical transcript label only
  shell: "Running a command on the café computer",
  coworker_result: "Reading a colleague's answer",
  present: "Preparing something to show you",
  prompt_user: "Asking you a question",
  manage_routine: "Managing a scheduled follow-up",
  request_routine: "Asking you to add a routine",
  request_instagram: "Instagram approval",
  send_email: "Asking you to send an email",
  create_image: "Creating a picture",
  required_action: "Needs a step we can't show here",
  approval: "Waiting for your approval",
};

// A service that did not connect is recorded as "<server>/initialize". Name the service, so the owner knows which one.
const services: Record<string, string> = { google_gmail: "Gmail", google_drive: "Google Drive", google_calendar: "Google Calendar",
  google_sheets: "Google Sheets", google_docs: "Google Docs", composio_instagram: "Instagram", square: "Square",
  toast: "Toast", computer: "Café computer", web: "Web search" };

/** Where an answer comes from, in one line: the services its employee really read for it, never a link. */
export function sourceLine(sources: readonly string[]) {
  const names = [...new Set(sources.map(source => services[source] ?? "Another connected service"))];
  return names.length ? (names.length > 1 ? "Sources: " : "Source: ") + names.join(", ") : "";
}

export function toolLabel(name: string | undefined) {
  if (name === connectionStep) return "Connecting to the café's tools";
  if (name?.endsWith("/" + connectionStep)) return "Connecting to " + (services[name.split("/")[0]] ?? "a service");
  return (name && labels[name]) || "Working on a step";
}
