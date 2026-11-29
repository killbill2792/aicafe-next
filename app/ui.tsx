import type { ComponentPropsWithoutRef } from "react";

const icons = {
  panel: "M3 5h18v14H3z M9 5v14 M5.8 8h.4 M5.8 11h.4",
  thread: "M20 11.5a7.5 7.5 0 0 1-7.5 7.5H4l1.5-3a7.5 7.5 0 1 1 14.5-4.5Z",
  chevron: "m9 6 6 6-6 6",
  close: "m6 6 12 12M18 6 6 18",
  exit: "M10 4H5v16h5 M9 12h11m-4-4 4 4-4 4",
  send: "M12 19V5m-6 6 6-6 6 6",
  latest: "M12 5v14m-6-6 6 6 6-6",
  stop: "M7 7h10v10H7z",
  copy: "M8 8h12v12H8z M16 4H4v12",
  check: "m5 12 4 4L19 6",
};

export function Icon({ name }: { name: keyof typeof icons }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="icon"
    >
      <path d={icons[name]} />
    </svg>
  );
}

export function Brand() {
  return (
    <span className="brand">
      <span className="brand-mark" aria-hidden="true" />
      AI Cafe
    </span>
  );
}

export type Employee = { id: string; name: string; role: string };

const colors = ["mint", "lilac", "amber", "blue", "rose"];

export function Avatar({ employee }: { employee: Employee }) {
  let hash = 2166136261;
  for (const character of employee.id) {
    hash = Math.imul(hash ^ (character.codePointAt(0) ?? 0), 16777619);
  }
  const color = colors[(hash >>> 8) % colors.length];
  return (
    <span className="avatar" data-color={color} aria-hidden="true">
      <span>{Array.from(employee.name)[0]?.toLocaleUpperCase()}</span>
    </span>
  );
}

export function IconButton({
  icon,
  className = "",
  ...props
}: ComponentPropsWithoutRef<"button"> & {
  icon: keyof typeof icons;
  "aria-label": string;
}) {
  return (
    <button type="button" {...props} className={`icon-button ${className}`}>
      <Icon name={icon} />
    </button>
  );
}
