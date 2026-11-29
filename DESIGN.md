# AI Cafe design system

AI Cafe opens into a conversation with an employee. The employee’s identity, current thread, response and next action should be easy to find at a glance. The desktop rail keeps the team and the selected employee’s conversation history visible. The same navigation opens as a modal drawer on smaller screens. Account actions live at the bottom of the navigation.

## Foundations

- Use the semantic colors in `app/design-tokens.css` for the canvas, surfaces, borders, text, focus and feedback. Mint marks the main action and focus. Keep content readable without relying on color alone.
- Use the bundled Geist typeface. Keep message text at 16 px, with smaller labels for employee roles and secondary controls. Use spacing tokens for repeated gaps and keep the response column within the shared reading width.
- Prefer persistent controls in predictable locations. Keep the touch target at 44 px. The one-line composer is 52 px high at the default text size and expands when the owner types multiple lines. Keep it anchored clear of the device safe area.

## Components

- Reuse `Brand`, `Avatar`, `Icon` and `IconButton` from `app/ui.tsx`. Employee avatar colors derive from stable IDs. Always show the employee’s name alongside the avatar when the identity matters.
- Extend `WorkspaceNavigation` for team and history needs so keyboard and touch users get the same structure and state. Use the native dialog for the mobile drawer and keep focus inside it while open.
- Use Assistant UI’s thread, message and composer primitives in the conversation surface. Keep authored responses in the transcript, including tables, citations, files and native actions. Wide examples scroll within the response instead of widening the page.
- Use the same tokens for loading, empty and recovery states. Use visible focus and labels, and respect reduced-motion preferences.

## Review and regression checks

The Playwright workflow tests the running Next.js app with disposable services and compares rendered screenshots of the desktop chat, mobile chat, mobile navigation, and a rich response. The reference images in `dev/verification/conversation-screenshots` are the proposal for owner approval. Review any changes to them against the real screens before updating the references. See the owner conversation browser check in `README.md`.
