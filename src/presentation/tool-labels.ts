/**
 * What the owner reads for a tool call. Employees' tools have internal names; the owner sees plain words about what
 * the employee is doing, never how the product is wired. A tool without a label here is shown generically, so a
 * new internal tool never leaks its name to the screen.
 */
const labels: Record<string, string> = {
  employee_profile: "Reading their own role",
  query_business: "Looking at the business records",
  cafe_knowledge: "Checking café knowledge",
  remember_cafe_knowledge: "Saving a café finding",
  revise_cafe_knowledge: "Correcting a café finding",
  toast_read: "Checking current café data",
  list_coworkers: "Checking who can help",
  ask_coworker: "Asking a colleague",
  run_hosted_task: "Using hosted execution",
  coworker_result: "Reading a colleague's answer",
  present: "Preparing something to show you",
  prompt_user: "Asking you a question",
  required_action: "Needs a step we can't show here",
  approval: "Waiting for your approval",
};

export function toolLabel(name: string | undefined) {
  return (name && labels[name]) || "Working on a step";
}
