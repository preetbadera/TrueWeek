interface IconProps {
  className?: string;
}

export function BrandMark({ className = "h-4 w-4" }: IconProps) {
  return (
    <svg
      className={className}
      viewBox="0 0 18 18"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <rect
        x="2"
        y="3.5"
        width="14"
        height="12.5"
        rx="2.5"
        stroke="currentColor"
        strokeWidth="1.65"
      />
      <path
        d="M2 7.25H16M6 2V4.5M12 2V4.5"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
      />
      <path
        d="M6.25 11.4L8.05 13.1L12 9.5"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function LockIcon({ className = "h-3 w-3" }: IconProps) {
  return (
    <svg
      className={className}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3.2" y="7" width="9.6" height="6.8" rx="1.6" />
      <path d="M5.2 7V5a2.8 2.8 0 0 1 5.6 0v2" />
    </svg>
  );
}

export function UploadIcon({ className = "h-4 w-4" }: IconProps) {
  return (
    <svg
      className={className}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M10 13V4" />
      <path d="M6.5 7.5 10 4l3.5 3.5" />
      <path d="M3.5 13.5v1.8A1.7 1.7 0 0 0 5.2 17h9.6a1.7 1.7 0 0 0 1.7-1.7v-1.8" />
    </svg>
  );
}

export function CodeIcon({ className = "h-3.5 w-3.5" }: IconProps) {
  return (
    <svg
      className={className}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M5.5 4.5 2.2 8l3.3 3.5M10.5 4.5 13.8 8l-3.3 3.5" />
    </svg>
  );
}

export function BookIcon({ className = "h-3.5 w-3.5" }: IconProps) {
  return (
    <svg
      className={className}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2.5 3.2A1.2 1.2 0 0 1 3.7 2h3.1A1.7 1.7 0 0 1 8 2.5 1.7 1.7 0 0 1 9.2 2h3.1a1.2 1.2 0 0 1 1.2 1.2v9.6a.7.7 0 0 1-.8.7 8 8 0 0 0-4.7 1 8 8 0 0 0-4.7-1 .7.7 0 0 1-.8-.7V3.2Z" />
      <path d="M8 2.5v12" />
    </svg>
  );
}

export function RocketIcon({ className = "h-3.5 w-3.5" }: IconProps) {
  return (
    <svg
      className={className}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M9.6 2.2c2.1-.1 3.5.3 4.2 1-0.1 1.9-.9 4-2.8 5.9L8.3 11.8 4.2 7.7 6.9 5c1.2-1.2 1.9-2.2 2.7-2.8Z" />
      <path d="M4.2 7.7 2 8.3l1.7 2.1M8.3 11.8l-.6 2.2-2.1-1.7" />
      <circle cx="10.4" cy="5.6" r="1" />
    </svg>
  );
}

export function BriefcaseIcon({ className = "h-3.5 w-3.5" }: IconProps) {
  return (
    <svg
      className={className}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="2" y="4.8" width="12" height="8.7" rx="1.6" />
      <path d="M5.6 4.8V3.6A1.2 1.2 0 0 1 6.8 2.4h2.4a1.2 1.2 0 0 1 1.2 1.2v1.2M2 8.6h12" />
    </svg>
  );
}

export function HeartIcon({ className = "h-3.5 w-3.5" }: IconProps) {
  return (
    <svg
      className={className}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M8 13.4s-5.2-3.1-5.2-6.7A2.9 2.9 0 0 1 8 4.9a2.9 2.9 0 0 1 5.2 1.8c0 3.6-5.2 6.7-5.2 6.7Z" />
    </svg>
  );
}

export function UndoIcon({ className = "h-3.5 w-3.5" }: IconProps) {
  return (
    <svg
      className={className}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M5.2 4 2.4 6.8l2.8 2.8" />
      <path d="M2.6 6.8H9a4.2 4.2 0 0 1 0 8.4H7.2" transform="translate(0 -1.8)" />
    </svg>
  );
}

export function CheckCircleIcon({ className = "h-4 w-4" }: IconProps) {
  return (
    <svg
      className={className}
      viewBox="0 0 18 18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="9" cy="9" r="6.8" />
      <path d="m6.2 9.1 1.9 1.9 3.8-4" />
    </svg>
  );
}

export function ClockIcon({ className = "h-4 w-4" }: IconProps) {
  return (
    <svg
      className={className}
      viewBox="0 0 18 18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="9" cy="9" r="6.8" />
      <path d="M9 5.3V9l2.6 1.7" />
    </svg>
  );
}

export function SlidersIcon({ className = "h-4 w-4" }: IconProps) {
  return (
    <svg
      className={className}
      viewBox="0 0 18 18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3 5h12M3 9h12M3 13h12" />
      <circle cx="6.5" cy="5" r="1.5" fill="currentColor" />
      <circle cx="11.5" cy="9" r="1.5" fill="currentColor" />
      <circle cx="7.5" cy="13" r="1.5" fill="currentColor" />
    </svg>
  );
}

export function CalendarIcon({ className = "h-4 w-4" }: IconProps) {
  return (
    <svg
      className={className}
      viewBox="0 0 18 18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="2.2" y="3.5" width="13.6" height="12" rx="2" />
      <path d="M2.2 7.2h13.6M6 2v2.8M12 2v2.8" />
    </svg>
  );
}
