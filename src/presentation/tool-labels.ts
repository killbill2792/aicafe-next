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
  revise_lesson: "Updating a lesson",
  list_coworkers: "Checking who can help",
  message_coworker: "Messaging a colleague",
  ask_coworker: "Asking a colleague", // Historical transcript label only
  open_live_desktop: "Opening the shared browser",
  request_desktop_handoff: "Requesting your help in the browser",
  live_desktop_screenshot: "Checking the screen",
  live_desktop_click: "Clicking in the browser",
  live_desktop_scroll: "Scrolling the page",
  live_desktop_type: "Entering text",
  live_desktop_key: "Using the keyboard",
  live_desktop_back: "Going back",
  stop_live_desktop: "Closing the browser",
  run_hosted_task: "Using hosted execution",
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

export function toolLabel(name: string | undefined) {
  return (name && labels[name]) || "Working on a step";
}
