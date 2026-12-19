import type { SVGProps } from "react";

const base: SVGProps<SVGSVGElement> = {
  width: 18,
  height: 18,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.6,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": true,
  focusable: false,
};

export function LibraryIcon(props: SVGProps<SVGSVGElement>) {
  return <svg {...base} {...props}><path d="M3.5 7.5A2 2 0 0 1 5.5 5.5h3.6l1.8 2h7.6a2 2 0 0 1 2 2v6.5a2 2 0 0 1-2 2H5.5a2 2 0 0 1-2-2z" /></svg>;
}

export function ShieldIcon(props: SVGProps<SVGSVGElement>) {
  return <svg {...base} {...props}><path d="M12 3.2 19 6v5.4c0 4.4-2.9 7.4-7 9-4.1-1.6-7-4.6-7-9V6z" /><path d="M9.3 12.2l1.9 1.9 3.6-3.9" /></svg>;
}

export function UserIcon(props: SVGProps<SVGSVGElement>) {
  return <svg {...base} {...props}><circle cx="12" cy="8.2" r="3.4" /><path d="M5.2 20a6.8 6.8 0 0 1 13.6 0" /></svg>;
}

export function SettingsIcon(props: SVGProps<SVGSVGElement>) {
  return <svg {...base} {...props}><path d="M4 8h9M17 8h3M4 16h3M11 16h9" /><circle cx="15" cy="8" r="2.2" /><circle cx="9" cy="16" r="2.2" /></svg>;
}

export function SearchIcon(props: SVGProps<SVGSVGElement>) {
  return <svg {...base} {...props}><circle cx="11" cy="11" r="6.2" /><path d="M20 20l-3.6-3.6" /></svg>;
}

export function ChevronDownIcon(props: SVGProps<SVGSVGElement>) {
  return <svg {...base} {...props}><path d="M6 9.5l6 6 6-6" /></svg>;
}

export function ChevronLeftIcon(props: SVGProps<SVGSVGElement>) {
  return <svg {...base} {...props}><path d="M14.5 6l-6 6 6 6" /></svg>;
}

export function ChevronRightIcon(props: SVGProps<SVGSVGElement>) {
  return <svg {...base} {...props}><path d="M9.5 6l6 6-6 6" /></svg>;
}

export function MoreIcon(props: SVGProps<SVGSVGElement>) {
  return <svg {...base} {...props}><circle cx="5" cy="12" r="1.4" /><circle cx="12" cy="12" r="1.4" /><circle cx="19" cy="12" r="1.4" /></svg>;
}

export function UploadIcon(props: SVGProps<SVGSVGElement>) {
  return <svg {...base} {...props}><path d="M12 19V6" /><path d="M7.5 10.5 12 6l4.5 4.5" /><path d="M5 20h14" /></svg>;
}

export function DownloadIcon(props: SVGProps<SVGSVGElement>) {
  return <svg {...base} {...props}><path d="M12 5v13" /><path d="M7.5 13.5 12 18l4.5-4.5" /><path d="M5 20h14" /></svg>;
}

export function FileTextIcon(props: SVGProps<SVGSVGElement>) {
  return <svg {...base} {...props}><path d="M7 3.5h7l4 4V20a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1z" /><path d="M14 3.5V8h4" /><path d="M9 13h6M9 16.5h6" /></svg>;
}

export function LogoutIcon(props: SVGProps<SVGSVGElement>) {
  return <svg {...base} {...props}><path d="M15 8V5.5a1.5 1.5 0 0 0-1.5-1.5h-7A1.5 1.5 0 0 0 5 5.5v13A1.5 1.5 0 0 0 6.5 20h7a1.5 1.5 0 0 0 1.5-1.5V16" /><path d="M10 12h10" /><path d="M17 8.5 20.5 12 17 15.5" /></svg>;
}

export function CheckIcon(props: SVGProps<SVGSVGElement>) {
  return <svg {...base} {...props}><path d="M5 12.5 9.5 17 19 7" /></svg>;
}

export function InboxIcon(props: SVGProps<SVGSVGElement>) {
  return <svg {...base} width={24} height={24} {...props}><path d="M3.5 13.5 6 6.5a1.5 1.5 0 0 1 1.4-1h9.2a1.5 1.5 0 0 1 1.4 1l2.5 7" /><path d="M3.5 13.5h4l1.3 2.2h6.4l1.3-2.2h4v4a1.5 1.5 0 0 1-1.5 1.5H5a1.5 1.5 0 0 1-1.5-1.5z" /></svg>;
}
