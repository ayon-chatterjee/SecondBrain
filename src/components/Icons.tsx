// Hand-picked line icons as inline SVG — keeps the dependency list tight and
// lets every icon inherit the warm ink color via currentColor.

interface IconProps {
  className?: string;
  size?: number;
  strokeWidth?: number;
}

function base(size = 20, sw = 1.75) {
  return {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: sw,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };
}

export const HomeIcon = ({ className, size, strokeWidth }: IconProps) => (
  <svg {...base(size, strokeWidth)} className={className}>
    <path d="M3 10.5 12 3l9 7.5" />
    <path d="M5 9.5V20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9.5" />
    <path d="M9.5 21v-6h5v6" />
  </svg>
);

export const NotesIcon = ({ className, size, strokeWidth }: IconProps) => (
  <svg {...base(size, strokeWidth)} className={className}>
    <path d="M6 3h9l4 4v14a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z" />
    <path d="M14 3v5h5" />
    <path d="M8.5 13h7M8.5 16.5h7" />
  </svg>
);

export const GraphIcon = ({ className, size, strokeWidth }: IconProps) => (
  <svg {...base(size, strokeWidth)} className={className}>
    <circle cx="6" cy="7" r="2.2" />
    <circle cx="18" cy="6" r="2.2" />
    <circle cx="17" cy="18" r="2.2" />
    <circle cx="7" cy="17" r="2.2" />
    <path d="M8 8.2 16 7M8.2 15.6 16 17.4M7 14.8 7 9.2M8.9 16.2 15.4 7.8" />
  </svg>
);

export const AskIcon = ({ className, size, strokeWidth }: IconProps) => (
  <svg {...base(size, strokeWidth)} className={className}>
    <path d="M21 12a8 8 0 0 1-11.5 7.2L4 21l1.8-5.5A8 8 0 1 1 21 12Z" />
    <path d="M9.2 9.4a2.8 2.8 0 0 1 5.3 1c0 1.9-2.8 2.5-2.8 2.5" />
    <path d="M11.7 16.2h.01" />
  </svg>
);

export const ExportIcon = ({ className, size, strokeWidth }: IconProps) => (
  <svg {...base(size, strokeWidth)} className={className}>
    <path d="M12 3v12" />
    <path d="m8 7 4-4 4 4" />
    <path d="M5 14v5a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-5" />
  </svg>
);

export const SettingsIcon = ({ className, size, strokeWidth }: IconProps) => (
  <svg {...base(size, strokeWidth)} className={className}>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
  </svg>
);

export const SearchIcon = ({ className, size, strokeWidth }: IconProps) => (
  <svg {...base(size, strokeWidth)} className={className}>
    <circle cx="11" cy="11" r="7" />
    <path d="m21 21-4.3-4.3" />
  </svg>
);

export const PlusIcon = ({ className, size, strokeWidth }: IconProps) => (
  <svg {...base(size, strokeWidth)} className={className}>
    <path d="M12 5v14M5 12h14" />
  </svg>
);

export const LinkIcon = ({ className, size, strokeWidth }: IconProps) => (
  <svg {...base(size, strokeWidth)} className={className}>
    <path d="M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1.5 1.5" />
    <path d="M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1.5-1.5" />
  </svg>
);

export const GlobeIcon = ({ className, size, strokeWidth }: IconProps) => (
  <svg {...base(size, strokeWidth)} className={className}>
    <circle cx="12" cy="12" r="9" />
    <path d="M3 12h18M12 3c2.5 2.7 2.5 15.3 0 18M12 3c-2.5 2.7-2.5 15.3 0 18" />
  </svg>
);

export const PlayIcon = ({ className, size, strokeWidth }: IconProps) => (
  <svg {...base(size, strokeWidth)} className={className}>
    <rect x="3" y="5" width="18" height="14" rx="3" />
    <path d="m10 9 5 3-5 3V9Z" fill="currentColor" stroke="none" />
  </svg>
);

export const SparkIcon = ({ className, size, strokeWidth }: IconProps) => (
  <svg {...base(size, strokeWidth)} className={className}>
    <path d="M12 3l1.6 4.8L18.5 9l-4.9 1.2L12 15l-1.6-4.8L5.5 9l4.9-1.2L12 3Z" />
    <path d="M18 14l.7 2.1 2.1.7-2.1.7L18 20l-.7-2.5-2.1-.7 2.1-.7L18 14Z" />
  </svg>
);

export const ArrowLeftIcon = ({ className, size, strokeWidth }: IconProps) => (
  <svg {...base(size, strokeWidth)} className={className}>
    <path d="M19 12H5M12 19l-7-7 7-7" />
  </svg>
);

export const TrashIcon = ({ className, size, strokeWidth }: IconProps) => (
  <svg {...base(size, strokeWidth)} className={className}>
    <path d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M6 7l1 13a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-13" />
  </svg>
);

export const EyeIcon = ({ className, size, strokeWidth }: IconProps) => (
  <svg {...base(size, strokeWidth)} className={className}>
    <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
    <circle cx="12" cy="12" r="3" />
  </svg>
);

export const PencilIcon = ({ className, size, strokeWidth }: IconProps) => (
  <svg {...base(size, strokeWidth)} className={className}>
    <path d="M4 20h4L18.5 9.5a2 2 0 0 0-3-3L5 17v3Z" />
    <path d="M13.5 6.5l3 3" />
  </svg>
);

export const CheckIcon = ({ className, size, strokeWidth }: IconProps) => (
  <svg {...base(size, strokeWidth)} className={className}>
    <path d="M4 12.5 9 17.5 20 6.5" />
  </svg>
);

export const FolderIcon = ({ className, size, strokeWidth }: IconProps) => (
  <svg {...base(size, strokeWidth)} className={className}>
    <path d="M3 7a1 1 0 0 1 1-1h5l2 2h8a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7Z" />
  </svg>
);

export const MicIcon = ({ className, size, strokeWidth }: IconProps) => (
  <svg {...base(size, strokeWidth)} className={className}>
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M6 11a6 6 0 0 0 12 0" />
    <path d="M12 17v4M9 21h6" />
  </svg>
);

export const StopIcon = ({ className, size, strokeWidth }: IconProps) => (
  <svg {...base(size, strokeWidth)} className={className}>
    <rect x="6" y="6" width="12" height="12" rx="2.5" fill="currentColor" stroke="none" />
  </svg>
);

export const UndoIcon = ({ className, size, strokeWidth }: IconProps) => (
  <svg {...base(size, strokeWidth)} className={className}>
    <path d="M9 14 4 9l5-5" />
    <path d="M4 9h11a5 5 0 0 1 0 10h-3" />
  </svg>
);

export const MenuIcon = ({ className, size, strokeWidth }: IconProps) => (
  <svg {...base(size, strokeWidth)} className={className}>
    <path d="M4 7h16M4 12h16M4 17h16" />
  </svg>
);

export const XIcon = ({ className, size, strokeWidth }: IconProps) => (
  <svg {...base(size, strokeWidth)} className={className}>
    <path d="M6 6l12 12M18 6L6 18" />
  </svg>
);

export const ChevronDownIcon = ({ className, size, strokeWidth }: IconProps) => (
  <svg {...base(size, strokeWidth)} className={className}>
    <path d="M6 9l6 6 6-6" />
  </svg>
);

export const ChevronRightIcon = ({ className, size, strokeWidth }: IconProps) => (
  <svg {...base(size, strokeWidth)} className={className}>
    <path d="M9 6l6 6-6 6" />
  </svg>
);

export const GraphNodeIcon = ({ className, size, strokeWidth }: IconProps) => (
  <svg {...base(size, strokeWidth)} className={className}>
    <circle cx="12" cy="5" r="2.2" />
    <circle cx="5" cy="18" r="2.2" />
    <circle cx="19" cy="18" r="2.2" />
    <path d="M11 7 6 16M13 7l5 9M7 18h10" />
  </svg>
);

export const PinIcon = ({ className, size, strokeWidth }: IconProps) => (
  <svg {...base(size, strokeWidth)} className={className}>
    <path d="M9 3h6l-1 6 3 3v2H7v-2l3-3-1-6Z" />
    <path d="M12 14v7" />
  </svg>
);

export const CalendarIcon = ({ className, size, strokeWidth }: IconProps) => (
  <svg {...base(size, strokeWidth)} className={className}>
    <rect x="3.5" y="5" width="17" height="16" rx="2.5" />
    <path d="M3.5 9.5h17M8 3v4M16 3v4" />
  </svg>
);

export const TodayIcon = ({ className, size, strokeWidth }: IconProps) => (
  <svg {...base(size, strokeWidth)} className={className}>
    <rect x="3.5" y="5" width="17" height="16" rx="2.5" />
    <path d="M3.5 9.5h17M8 3v4M16 3v4" />
    <circle cx="12" cy="15" r="1.6" fill="currentColor" stroke="none" />
  </svg>
);

export const PhoneIcon = ({ className, size, strokeWidth }: IconProps) => (
  <svg {...base(size, strokeWidth)} className={className}>
    <rect x="6.5" y="2.5" width="11" height="19" rx="2.5" />
    <path d="M10.5 18.5h3" />
  </svg>
);

export const CommandIcon = ({ className, size, strokeWidth }: IconProps) => (
  <svg {...base(size, strokeWidth)} className={className}>
    <path d="M9 6.5A2.5 2.5 0 1 0 6.5 9H9V6.5Zm0 0V9m0 0h6m0 0V6.5A2.5 2.5 0 1 1 17.5 9H15Zm0 0v6m0 0h2.5A2.5 2.5 0 1 1 15 17.5V15Zm0 0H9m0 0v2.5A2.5 2.5 0 1 1 6.5 15H9Z" />
  </svg>
);

export const HistoryIcon = ({ className, size, strokeWidth }: IconProps) => (
  <svg {...base(size, strokeWidth)} className={className}>
    <path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1L3.5 8" />
    <path d="M3.5 4v4h4" />
    <path d="M12 8v4l3 2" />
  </svg>
);

export const ImageIcon = ({ className, size, strokeWidth }: IconProps) => (
  <svg {...base(size, strokeWidth)} className={className}>
    <rect x="3" y="4.5" width="18" height="15" rx="2.5" />
    <circle cx="8.5" cy="10" r="1.6" />
    <path d="m4 18 5-5 4 4 3-2.5L20 17" />
  </svg>
);

export const DotsIcon = ({ className, size, strokeWidth }: IconProps) => (
  <svg {...base(size, strokeWidth)} className={className}>
    <circle cx="5" cy="12" r="1.3" fill="currentColor" stroke="none" />
    <circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none" />
    <circle cx="19" cy="12" r="1.3" fill="currentColor" stroke="none" />
  </svg>
);

export const ListIcon = ({ className, size, strokeWidth }: IconProps) => (
  <svg {...base(size, strokeWidth)} className={className}>
    <path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01" />
  </svg>
);

export const InsightsIcon = ({ className, size, strokeWidth }: IconProps) => (
  <svg {...base(size, strokeWidth)} className={className}>
    <path d="M9 18h6" />
    <path d="M10 21h4" />
    <path d="M12 3a6 6 0 0 0-3.7 10.7c.6.5 1.2 1.2 1.2 2.3h5c0-1.1.6-1.8 1.2-2.3A6 6 0 0 0 12 3Z" />
    <path d="M12 8v3l1.6 1.2" />
  </svg>
);

export const brandMark = (size = 28) => (
  <svg width={size} height={size} viewBox="0 0 32 32" fill="none">
    <path
      d="M16 3c-4 0-6.5 2.6-6.5 5.6 0 .7.15 1.4.45 2C7.9 11.6 6.5 13.4 6.5 15.6c0 1.6.8 3 2 3.9-.3.6-.5 1.3-.5 2 0 3 2.7 5.5 6 5.5"
      stroke="#c96f3f"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <path
      d="M16 3c4 0 6.5 2.6 6.5 5.6 0 .7-.15 1.4-.45 2 2.05.99 3.45 2.8 3.45 5 0 1.6-.8 3-2 3.9.3.6.5 1.3.5 2 0 3-2.7 5.5-6 5.5"
      stroke="#3a352e"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <circle cx="16" cy="16" r="2" fill="#c96f3f" />
  </svg>
);
